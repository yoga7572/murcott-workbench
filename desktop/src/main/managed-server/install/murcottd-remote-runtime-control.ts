import { MURCOTTD_STARTUP_READINESS_TIMEOUT_MS } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-profile-preflight'
import {
  MURCOTTD_LAUNCH_REUSED_MARKER,
  MURCOTTD_LAUNCH_SPAWNED_MARKER
} from './murcottd-remote-pid-marker'
import {
  parseLaunchMarkerPid,
  parseReusedIncumbentPid,
  posixRepairVerifiedSlotPidCommand
} from './murcottd-runtime-metadata-parse'
import {
  murcottdLaunchCommand,
  parseMurcottdReadinessOutput,
  type MurcottdLaunchSpec,
  type MurcottdReadinessParse
} from './murcottd-remote-launch'
import {
  hasWindowsMurcottdLaunchReport,
  readWindowsMurcottdLaunchReport,
  readWindowsMurcottdSlotRuntime,
  readWindowsMurcottdSlotEntry,
  windowsMurcottdLaunchCommand,
  windowsMurcottdLaunchRuntimeCommand
} from './murcottd-remote-launch-windows'
import {
  MURCOTTD_READINESS_WAIT_MAX_SECONDS,
  murcottdLaunchExitedDuringWait,
  murcottdReadinessWaitCommand,
  parseMurcottdReadinessWaitOutput
} from './murcottd-remote-readiness-wait'
import type { MurcottdHostTransport } from './murcottd-host-transport'
import { murcottdLaunchBlockTracker } from '../activation/murcottd-launch-blocked'
import { readinessMatchesReusedIncumbent } from './murcottd-reused-incumbent-readiness'
import { isRemoteTransportRefusal } from './remote-install-transport'
import { prepareMurcottdLaunchSshAuth } from './murcottd-ssh-auth-sock'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  execCommand,
  isSshCommandExitError,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import {
  currentMurcottdFence,
  isMurcottdFenceLost,
  MurcottdFenceLostError,
  posixMurcottdFenceGuard
} from '../activation/murcottd-activation-fence-scope'
import { murcottdWindowsHomeOpCommand } from './murcottd-remote-windows-node'
import { MURCOTTD_WINDOWS_FENCE_ARG } from '../host-state/murcottd-windows-host-fence-ops'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

// Pause even after early host answers to avoid a tight retry loop.
const READINESS_RETRY_PAUSE_MS = 1_000

export type MurcottdRemoteExecTarget = {
  conn: MurcottdHostTransport
  host: RemoteHostPlatform
  signal?: AbortSignal
  /** Locates the runtime store for host-record scripts; required on Windows, unused elsewhere. */
  remoteHome?: string
}

/** A held activation fence must still name this run before any host step. */
export async function execMurcottdRemote(
  target: MurcottdRemoteExecTarget,
  command: string,
  signal = target.signal,
  beforeDispatch?: () => void
): Promise<string> {
  const fence = currentMurcottdFence()
  const run = (line: string): Promise<string> =>
    execCommand(target.conn, line, {
      wrapCommand: target.host.commandDialect !== 'powershell',
      signal
    })
  try {
    if (!fence) {
      beforeDispatch?.()
      return await run(command)
    }
    if (!isWindowsRemoteHost(target.host)) {
      beforeDispatch?.()
      return await run(`${posixMurcottdFenceGuard(fence)} ${command}`)
    }
    // Host ops check ownership internally; other commands need a preceding check.
    if (!command.includes(MURCOTTD_WINDOWS_FENCE_ARG) && target.remoteHome) {
      await run(murcottdWindowsHomeOpCommand(target.host, target.remoteHome, 'fence-check', []))
    }
    beforeDispatch?.()
    return await run(command)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    throw isMurcottdFenceLost(error) ? new MurcottdFenceLostError() : error
  }
}

/** Only confirmed failures use fallback; unconfirmed failures and lost fences propagate. */
export function execMurcottdRemoteOr(
  target: MurcottdRemoteExecTarget,
  command: string,
  fallback = ''
): Promise<string> {
  return execMurcottdRemote(target, command).catch((error: unknown) => {
    if (isUnconfirmedSshCommandTermination(error) || error instanceof MurcottdFenceLostError) {
      throw error
    }
    return fallback
  })
}

/** Recovery paths must finish even when the request that started them was cancelled. */
export function withoutAbortSignal<T extends { signal?: AbortSignal }>(
  options: T
): Omit<T, 'signal'> {
  const { signal: _signal, ...rest } = options
  return rest
}

/**
 * A readiness read that failed this way will fail the same way on every retry, so the wait ends.
 * A refused transport (a WSL no-boot connect whose distro stopped) starts nothing more; retrying
 * it until the startup deadline only holds up the user connect queued behind it.
 */
function endsReadinessWait(error: unknown): boolean {
  return (
    isRemoteTransportRefusal(error) ||
    isUnconfirmedSshCommandTermination(error) ||
    error instanceof MurcottdFenceLostError
  )
}

export type MurcottdLaunchOwnership = 'launched' | 'reused' | 'blocked'
export type MurcottdLaunchReadinessResult = MurcottdReadinessParse & { reusedIncumbent?: boolean }

export async function launchMurcottdAndAwaitReadiness(
  target: MurcottdRemoteExecTarget & {
    readinessTimeoutMs?: number
    sleep?: (ms: number) => Promise<void>
    onLaunchOwnership?: (ownership: MurcottdLaunchOwnership, spawnedPid?: number | null) => void
  },
  spec: MurcottdLaunchSpec
): Promise<MurcottdLaunchReadinessResult> {
  let reusedIncumbent = false
  let reusedPid: number | null = null
  const launchBlocks = murcottdLaunchBlockTracker(target.conn, spec.activationRoot, target.host.os)
  if (isWindowsRemoteHost(target.host)) {
    const slotAnswer = await execMurcottdRemote(
      target,
      windowsMurcottdLaunchRuntimeCommand(target.host, spec.remoteInstallDir)
    )
    const slotRuntime = readWindowsMurcottdSlotRuntime(slotAnswer)
    const slotEntry = readWindowsMurcottdSlotEntry(slotAnswer, target.host, spec.remoteInstallDir)
    target.onLaunchOwnership?.('launched')
    readWindowsMurcottdLaunchReport(
      await windowsLaunchReportOutput(
        target,
        windowsMurcottdLaunchCommand(target.host, spec, slotRuntime, slotEntry)
      )
    )
  } else {
    const launchDetach = target.conn.murcottdLaunchDetach ?? 'nohup'
    const authSock = await prepareMurcottdLaunchSshAuth(target, spec.userDataDir)
    const launchCommand = murcottdLaunchCommand(
      target.host,
      spec,
      launchDetach,
      (await target.conn.murcottdLaunchEnv?.({ fullVersion: spec.fullVersion })) ?? [],
      authSock.options
    )
    let launchOutput: string
    try {
      launchOutput = await execMurcottdRemote(target, launchCommand)
    } catch (error) {
      if (
        isSshCommandExitError(error) &&
        error.stdout.split(/\r?\n/u).some((line) => line.trim() === MURCOTTD_LAUNCH_SPAWNED_MARKER)
      ) {
        target.onLaunchOwnership?.(
          'launched',
          parseLaunchMarkerPid(error.stdout, MURCOTTD_LAUNCH_SPAWNED_MARKER)
        )
      } else {
        await authSock.handleLaunchError(error, target)
      }
      throw launchBlocks.refusal(error)
    }
    const outputLines = launchOutput.split(/\r?\n/u).map((line) => line.trim())
    if (outputLines.includes(MURCOTTD_LAUNCH_REUSED_MARKER)) {
      reusedIncumbent = true
      reusedPid = parseReusedIncumbentPid(launchOutput)
      target.onLaunchOwnership?.('reused')
    } else if (outputLines.includes(MURCOTTD_LAUNCH_SPAWNED_MARKER)) {
      target.onLaunchOwnership?.(
        'launched',
        parseLaunchMarkerPid(launchOutput, MURCOTTD_LAUNCH_SPAWNED_MARKER)
      )
    }
    await authSock.handleDeferred(outputLines, target, spec.userDataDir)
  }
  const deadline = Date.now() + (target.readinessTimeoutMs ?? MURCOTTD_STARTUP_READINESS_TIMEOUT_MS)
  const sleep = target.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  let last = parseMurcottdReadinessOutput('')
  let lastWaitError: unknown
  // Always read once, even if client scheduling outlasted the deadline.
  for (let first = true; first || Date.now() < deadline; first = false) {
    target.signal?.throwIfAborted()
    const waitSeconds = Math.min(
      MURCOTTD_READINESS_WAIT_MAX_SECONDS,
      Math.ceil((deadline - Date.now()) / 1000)
    )
    let output: string
    try {
      output = await execMurcottdRemote(
        target,
        murcottdReadinessWaitCommand(target.host, spec.remoteInstallDir, waitSeconds)
      )
    } catch (error) {
      if (endsReadinessWait(error)) {
        throw error
      }
      // Failed reads do not prove launch failure; stopping here could kill a healthy candidate.
      lastWaitError = error
      console.warn(`[murcottd] readiness wait failed; retrying: ${errorMessage(error)}`)
      await sleep(READINESS_RETRY_PAUSE_MS)
      continue
    }
    target.signal?.throwIfAborted()
    last = parseMurcottdReadinessWaitOutput(target.host, output)
    if (last.state === 'ready' && reusedIncumbent) {
      let matched = false
      if (reusedPid !== null) {
        try {
          matched = await readinessMatchesReusedIncumbent(
            (command) => execMurcottdRemote(target, command),
            { host: target.host, spec, pid: reusedPid },
            last.readiness
          )
        } catch (error) {
          if (endsReadinessWait(error)) {
            throw error
          }
          lastWaitError = error
          console.warn(
            `[murcottd] readiness metadata validation failed; retrying: ${errorMessage(error)}`
          )
          await sleep(READINESS_RETRY_PAUSE_MS)
          continue
        }
      }
      if (!matched) {
        last = { state: 'pending' }
      } else if (reusedPid !== null) {
        await execMurcottdRemoteOr(
          target,
          posixRepairVerifiedSlotPidCommand({
            host: target.host,
            userDataDir: spec.userDataDir,
            remoteInstallDir: spec.remoteInstallDir,
            pid: reusedPid,
            runtimeId: last.readiness.runtimeId,
            legacyNodePath: spec.nodePath
          })
        )
      }
    }
    lastWaitError = undefined
    // An exited launch answers as the deadline would, so callers attach the same log tail.
    const launchExited = !reusedIncumbent && murcottdLaunchExitedDuringWait(target.host, output)
    if (last.state !== 'pending' || launchExited) {
      launchBlocks.settle(last.state)
      return reusedIncumbent ? { ...last, reusedIncumbent: true } : last
    }
    await sleep(READINESS_RETRY_PAUSE_MS)
  }
  if (lastWaitError !== undefined) {
    throw lastWaitError
  }
  return reusedIncumbent ? { ...last, reusedIncumbent: true } : last
}

/** The launcher writes its report before exiting nonzero, so a failed launch still names its cause. */
async function windowsLaunchReportOutput(
  target: MurcottdRemoteExecTarget,
  command: string
): Promise<string> {
  try {
    return await execMurcottdRemote(target, command)
  } catch (error) {
    // Without a report the command error carries the better diagnostic.
    if (isSshCommandExitError(error) && hasWindowsMurcottdLaunchReport(error.stdout)) {
      return error.stdout
    }
    throw error
  }
}
