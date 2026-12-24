import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { MurcottdActivationRecord } from '../activation/murcottd-activation-record'
import { readMurcottdActivationRecord } from '../activation/murcottd-activation-record-store'
import { resolveMurcottdRuntimeTarget } from '../lifecycle/murcottd-runtime-target'
import { LINUX_LIBC_FIRST_PROBE } from '../../node-runtime/linux-libc-probe'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { prepareWindowsMurcottdHost } from '../host-state/murcottd-windows-host-preparation'
import {
  isWslMurcottdHostTarget,
  type MurcottdHostTarget,
  type MurcottdHostTransport
} from './murcottd-host-transport'
import {
  decideMurcottdMachineHome,
  murcottdMachineDataRoot,
  murcottdMachineHomeDir,
  murcottdMachineHomeProbeCommand,
  murcottdMachineOwnershipUnresolvedMessage,
  parseMurcottdMachineHomeProbe
} from '../host-state/murcottd-machine-home'
import {
  murcottdMachineClaimCommand,
  readMurcottdMachineClaimAnswer
} from '../host-state/murcottd-machine-claim-command'
import {
  execMurcottdRemote,
  type MurcottdRemoteExecTarget
} from './murcottd-remote-runtime-control'
import { readRemoteHomeCommand } from '../../ssh/remote-exec/ssh-remote-commands'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  normalizeRemoteHome,
  validateRemoteHome,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { detectRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform-detection'
import { MurcottdHostUnsupportedError } from '../../murcottd/diagnostics/murcottd-host-unavailable'
import { rememberSshHostPlatform } from '../../ssh/remote-host/ssh-host-platform-memo'

/** Default SSH generic retains compatibility with lifecycle consumers requiring SSH-only fields. */
export type MurcottdRemoteContext<Target extends MurcottdHostTarget = SshTarget> = {
  activationRecord: MurcottdActivationRecord
  /** Select a compatible runtime when host glibc is below the default pin's floor. */
  serverTarget: NodeRuntimeTarget
  connection: MurcottdHostTransport
  host: RemoteHostPlatform
  /** Login or machine-specific home for shared-home isolation; userDataDir must follow the same owner. */
  remoteHome: string
  target: Target
  userDataDir: string
}

export async function resolveMurcottdRemoteContext<Target extends MurcottdHostTarget = SshTarget>(
  target: Target,
  connection: MurcottdHostTransport,
  signal?: AbortSignal,
  detectedHost?: RemoteHostPlatform,
  /**
   * Facts the caller already read on this host. `loginHome` serves only login-home placement;
   * `firstLibcProbeOutput` answers the libc probe's first command, whose fallbacks still run.
   */
  known: {
    loginHome?: string
    firstLibcProbeOutput?: string
    /** Replaces the plain activation record read; WSL reads its connect snapshot here. */
    readActivationRecord?: (
      target: MurcottdRemoteExecTarget & { remoteHome: string; userDataDir: string }
    ) => Promise<MurcottdActivationRecord>
  } = {}
): Promise<MurcottdRemoteContext<Target>> {
  const host = detectedHost ?? (await detectRemoteHostPlatform(connection, { signal }))
  if (!host) {
    throw new MurcottdHostUnsupportedError(
      isWslMurcottdHostTarget(target)
        ? 'Murcott’s server doesn’t support this WSL distro’s platform. Use an x64 or arm64 Linux distro.'
        : 'Murcott’s server doesn’t support this SSH host’s platform.'
    )
  }
  const remote = { conn: connection, host, signal }
  const { murcottdHome: remoteHome, userDataDir } = await resolveMurcottdMachineHome(
    remote,
    !isWslMurcottdHostTarget(target),
    known.loginHome
  )
  let firstLibcProbeOutput = known.firstLibcProbeOutput
  const serverTarget = await resolveMurcottdRuntimeTarget({
    conn: connection,
    host,
    signal,
    ...(firstLibcProbeOutput === undefined
      ? {}
      : {
          exec: async (command: string) => {
            if (command === LINUX_LIBC_FIRST_PROBE && firstLibcProbeOutput !== undefined) {
              const output = firstLibcProbeOutput
              firstLibcProbeOutput = undefined
              return output
            }
            // The fallbacks run exactly as the default exec would.
            return execCommand(connection, command, { signal })
          }
        })
  })
  if (!isWslMurcottdHostTarget(target)) {
    rememberSshHostPlatform(target.id, host, serverTarget)
  }
  if (isWindowsRemoteHost(host)) {
    // Prepare pinned Node before even reading activation state on Windows.
    await prepareWindowsMurcottdHost({
      conn: connection,
      host,
      remoteHome,
      serverTarget,
      signal
    })
  }
  const activationRecord = await (known.readActivationRecord ?? readMurcottdActivationRecord)({
    ...remote,
    remoteHome,
    userDataDir
  })
  return {
    activationRecord,
    serverTarget,
    connection,
    host,
    remoteHome,
    target,
    userDataDir
  }
}

/** Resolve per-machine state for shared POSIX homes; Windows and WSL retain login-home placement. */
export async function resolveMurcottdMachineHome(
  remote: MurcottdRemoteExecTarget,
  keyByMachine: boolean,
  knownLoginHome?: string
): Promise<{ loginHome: string; murcottdHome: string; userDataDir: string }> {
  const { host } = remote
  if (!keyByMachine || isWindowsRemoteHost(host)) {
    const loginHome = normalizeRemoteHome(
      knownLoginHome ?? (await execMurcottdRemote(remote, readRemoteHomeCommand(host))),
      host
    )
    if (!validateRemoteHome(loginHome, host)) {
      throw new Error(`Remote home is not a valid path: ${loginHome.slice(0, 100)}`)
    }
    return {
      loginHome,
      murcottdHome: loginHome,
      userDataDir: joinRemotePath(host, loginHome, '.murcott-shell')
    }
  }
  const probe = parseMurcottdMachineHomeProbe(
    await execMurcottdRemote(remote, murcottdMachineHomeProbeCommand(host)),
    host
  )
  const { loginHome } = probe
  let decision = decideMurcottdMachineHome(probe, host)
  if (decision.kind === 'unresolved') {
    throw new Error(
      murcottdMachineOwnershipUnresolvedMessage(
        decision.machineKey,
        probe.identity?.hostname ?? null,
        decision.cause
      )
    )
  }
  if (decision.kind === 'claim') {
    const won = readMurcottdMachineClaimAnswer(
      await execMurcottdRemote(
        remote,
        murcottdMachineClaimCommand(host, loginHome, decision.machineKey)
      )
    )
    if (won.state !== 'present') {
      throw new Error(won.message)
    }
    decision =
      won.machineKey === decision.machineKey
        ? { kind: 'login-home' }
        : { kind: 'machine-home', machineKey: decision.machineKey }
  }
  if (decision.kind === 'login-home') {
    return {
      loginHome,
      murcottdHome: loginHome,
      userDataDir: joinRemotePath(host, loginHome, '.murcott-shell')
    }
  }
  const murcottdHome = murcottdMachineHomeDir(host, loginHome, decision.machineKey)
  await execMurcottdRemote(remote, `umask 077; mkdir -p ${quotePosixShell(murcottdHome)}`)
  return {
    loginHome,
    murcottdHome,
    userDataDir: murcottdMachineDataRoot(host, loginHome, decision.machineKey)
  }
}
