// Preferred ports may belong to other runtimes; tunnel to the active slot's published bound port.
import {
  getRuntimeSshAccess,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { PRIMARY_RUNTIME_METADATA_FILE } from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { MURCOTTD_LOCK_FILE_NAME } from '../../murcottd/instance-lock/murcottd-instance-lock'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import type { ServeReadiness } from '../../server/serve-readiness'
import { managedMurcottdInstallDir } from './murcottd-managed-runtime-context'
import {
  resolveMurcottdRemoteContext,
  type MurcottdRemoteContext
} from '../install/murcottd-remote-context'
import {
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from '../install/murcottd-remote-host-support'
import { posixSlotServerArgsMatchShellFunction } from '../install/murcottd-remote-pid-marker'
import { selectMurcottdSlotRuntimeCommand } from '../install/murcottd-remote-runtime'
import {
  parseMurcottdReadinessWaitOutput,
  readMurcottdReadinessNowCommand
} from '../install/murcottd-remote-readiness-wait'
import {
  execMurcottdRemote,
  type MurcottdRemoteExecTarget
} from '../install/murcottd-remote-runtime-control'
import { refreshManagedMurcottdSshAuthSock } from '../install/murcottd-ssh-auth-sock'
import {
  MURCOTTD_RUNTIME_METADATA_MAX_BYTES,
  parseEndpointPort,
  parseMurcottdRuntimeMetadataEndpoint,
  posixMetadataIncarnationCheckShell
} from '../install/murcottd-runtime-metadata-parse'
import type { MurcottdHostTarget, MurcottdHostTransport } from '../install/murcottd-host-transport'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'

export { parseEndpointPort, parseMurcottdRuntimeMetadataEndpoint }

export type MurcottdTunnelPortInput = {
  environment: KnownRuntimeEnvironment
  target: SshTarget
  connection: MurcottdHostTransport
}

export function murcottdBoundPort(readiness: Pick<ServeReadiness, 'boundEndpoint'>): number | null {
  return parseEndpointPort(readiness.boundEndpoint)
}

async function readLiveRuntimeMetadataPort(
  context: MurcottdRemoteContext,
  remoteInstallDir: string
): Promise<number | null> {
  if (isWindowsRemoteHost(context.host)) {
    return null
  }
  const metadataPath = quotePosixShell(
    joinRemotePath(context.host, context.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const launcher = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, MURCOTTD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, MURCOTTD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(context.host, remoteInstallDir, MURCOTTD_STANDALONE_POSIX_EXECUTABLE)
  )
  const lockPath = quotePosixShell(
    joinRemotePath(context.host, context.userDataDir, MURCOTTD_LOCK_FILE_NAME)
  )
  const statStampExpr =
    context.host.os === 'darwin'
      ? `stat -f "%m:%i" ${metadataPath} 2>/dev/null`
      : `stat -c "%Y:%i" ${metadataPath} 2>/dev/null`
  const incarnationCheck = posixMetadataIncarnationCheckShell(
    context.host,
    '"$murcottd_mpid"',
    lockPath
  )
  // Read, validate incarnation, and emit the exact same metadata snapshot in one command so a concurrent rewrite cannot split port and PID checks.
  const probe = [
    `[ -r ${metadataPath} ] || exit 0;`,
    `murcottd_st1=$(${statStampExpr}); [ -n "$murcottd_st1" ] || exit 0;`,
    `murcottd_raw=$(head -c ${MURCOTTD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null) || exit 0;`,
    `murcottd_st2=$(${statStampExpr}); [ "$murcottd_st1" = "$murcottd_st2" ] || exit 0;`,
    'murcottd_mm=${murcottd_st1%%:*};',
    'murcottd_mpid=$(printf "%s\\n" "$murcottd_raw" | sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' | head -n 1);',
    'case "$murcottd_mpid" in "" | 0* | *[!0-9]* | ??????????*) exit 0 ;; esac;',
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `murcottd_runtime=$( { ${selectMurcottdSlotRuntimeCommand(context.host, remoteInstallDir, '')}; } >/dev/null 2>&1 && printf "%s" "$murcottd_runtime" ) || murcottd_runtime=;`,
    `murcottd_launcher=${launcher}; murcottd_server=${server}; murcottd_standalone=${standalone};`,
    posixSlotServerArgsMatchShellFunction(),
    'murcottd_alive "$murcottd_mpid" || exit 0;',
    'murcottd_ma=$(murcottd_args "$murcottd_mpid") && murcottd_matches_args "$murcottd_ma" || exit 0;',
    incarnationCheck,
    'printf "%s\\n%s\\n" "$murcottd_mpid" "$murcottd_raw"'
  ].join(' ')
  const output = await execMurcottdRemote({ conn: context.connection, host: context.host }, probe)
  const newline = output.indexOf('\n')
  if (newline === -1) {
    return null
  }
  const validatedPid = Number(output.slice(0, newline).trim())
  const candidate = parseMurcottdRuntimeMetadataEndpoint(output.slice(newline + 1))
  return candidate && candidate.pid === validatedPid ? candidate.port : null
}

async function readManagedMurcottdSlotReadiness(
  target: MurcottdRemoteExecTarget & { remoteInstallDir: string }
): Promise<ServeReadiness | null> {
  const parsed = parseMurcottdReadinessWaitOutput(
    target.host,
    await execMurcottdRemote(
      target,
      readMurcottdReadinessNowCommand(target.host, target.remoteInstallDir)
    )
  )
  return parsed.state === 'ready' ? parsed.readiness : null
}

export async function readActiveManagedMurcottdReadiness(input: {
  target: MurcottdHostTarget
  connection: MurcottdHostTransport
}): Promise<ServeReadiness | null> {
  const context = await resolveMurcottdRemoteContext(input.target, input.connection)
  const active = context.activationRecord.active
  if (!active) {
    return null
  }
  return readManagedMurcottdSlotReadiness({
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    remoteInstallDir: managedMurcottdInstallDir(context, active)
  })
}

async function readActiveSlotBoundPort(
  input: MurcottdTunnelPortInput,
  options?: { refreshSshAuthSock?: boolean }
): Promise<number | null> {
  if (!input.environment.murcottdDeployment) {
    return null
  }
  const context = await resolveMurcottdRemoteContext(input.target, input.connection)
  if (options?.refreshSshAuthSock) {
    await refreshManagedMurcottdSshAuthSock(context)
  }
  const active = context.activationRecord.active
  if (!active) {
    return null
  }
  const remoteInstallDir = managedMurcottdInstallDir(context, active)
  // Prefer the active slot's live runtime metadata so a restarted server or stale readiness never pins an obsolete port.
  try {
    const livePort = await readLiveRuntimeMetadataPort(context, remoteInstallDir)
    if (livePort !== null) {
      return livePort
    }
  } catch {
    // Fall back to the slot readiness file when live metadata probing fails.
  }
  const readiness = await readManagedMurcottdSlotReadiness({
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    remoteInstallDir
  })
  return readiness ? murcottdBoundPort(readiness) : null
}

export async function resolveManagedMurcottdTunnelPort(
  input: MurcottdTunnelPortInput
): Promise<number> {
  const access = getRuntimeSshAccess(input.environment)
  if (!access) {
    throw new Error('Managed murcottd environment is missing its SSH tunnel dependency.')
  }
  try {
    return (await readActiveSlotBoundPort(input, { refreshSshAuthSock: true })) ?? access.remotePort
  } catch (error) {
    // Post-forward identity validation still detects a wrong server when falling back.
    console.warn(
      '[ssh] Could not read the managed Murcott server port; trying the preferred one:',
      error
    )
    return access.remotePort
  }
}

/** Missing or unreadable published ports never justify moving an existing tunnel. */
export async function readManagedMurcottdPublishedPort(
  input: MurcottdTunnelPortInput
): Promise<number | null> {
  try {
    return await readActiveSlotBoundPort(input)
  } catch {
    return null
  }
}

/** The server key the active slot offers to new pairings; null when unpublished or unreadable. */
export async function readManagedMurcottdPublishedKey(
  input: MurcottdTunnelPortInput
): Promise<string | null> {
  if (!input.environment.murcottdDeployment) {
    return null
  }
  try {
    const readiness = await readActiveManagedMurcottdReadiness(input)
    return readiness?.pairing.available
      ? (parsePairingCode(readiness.pairing.url)?.publicKeyB64 ?? null)
      : null
  } catch {
    return null
  }
}
