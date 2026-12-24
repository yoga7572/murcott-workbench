// Win32-OpenSSH kills session jobs; require native breakaway without WMI/PowerShell, then record PID plus creation time.
import {
  MURCOTTD_WINDOWS_BREAKAWAY_CONTRACT,
  parseWindowsBreakawayLaunchReport,
  WINDOWS_BREAKAWAY_ENV_FLAG,
  WINDOWS_BREAKAWAY_LAUNCH_FLAG,
  WINDOWS_BREAKAWAY_PROCESS_FILE_FLAG,
  WINDOWS_BREAKAWAY_STDERR_FLAG,
  WINDOWS_BREAKAWAY_STDERR_KEEP_PREVIOUS_FLAG,
  WINDOWS_BREAKAWAY_STDOUT_FLAG
} from '../../../shared/remote-runtime/murcottd-lifecycle/windows-breakaway-launch'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  murcottdWindowsNodeCommandLine,
  murcottdWindowsSlotOpCommand,
  readMurcottdWindowsEncodedAnswer
} from './murcottd-remote-windows-node'
import {
  MURCOTTD_WINDOWS_ENTRY_MARKER,
  MURCOTTD_WINDOWS_RUNTIME_MARKER
} from '../host-state/murcottd-windows-host-script'
import {
  MURCOTTD_LOG_FILENAME,
  MURCOTTD_READINESS_FILENAME,
  MURCOTTD_WINDOWS_PROCESS_FILENAME
} from './murcottd-remote-host-support'
import { murcottdManagedLaunchEnv, type MurcottdLaunchSpec } from './murcottd-remote-launch'
import { MURCOTTD_WINDOWS_LAUNCH_REFUSED_CODE } from '../../murcottd/diagnostics/murcottd-host-unavailable'

export class MurcottdWindowsLaunchRefusedError extends Error {
  readonly code = MURCOTTD_WINDOWS_LAUNCH_REFUSED_CODE
  constructor(reason: string) {
    super(
      `The Windows host refused to start murcottd outside the SSH session (${reason}). murcottd needs ` +
        'a job that allows breakaway and a slot with the process-tree launcher; it never falls ' +
        'back to WMI.'
    )
    this.name = 'MurcottdWindowsLaunchRefusedError'
  }
}

/** The launcher reported that it could not start murcottd. */
export class MurcottdWindowsLaunchFailedError extends Error {
  constructor(detail: string) {
    super(`murcottd's Windows launcher did not start the candidate: ${detail}.`)
    this.name = 'MurcottdWindowsLaunchFailedError'
  }
}

/** Resolve pinned slot runtime and remove stale instance-stop intent before launch. */
export function windowsMurcottdLaunchRuntimeCommand(
  host: RemoteHostPlatform,
  slotDir: string
): string {
  return murcottdWindowsSlotOpCommand(host, slotDir, 'slot-runtime', [
    slotDir,
    'clear-stop-request'
  ])
}

export function readWindowsMurcottdSlotRuntime(output: string): string {
  const runtime = readMurcottdWindowsEncodedAnswer(output, MURCOTTD_WINDOWS_RUNTIME_MARKER)
  if (!runtime) {
    throw new Error('The Windows host did not name the runtime this murcottd slot needs.')
  }
  return runtime
}

/** Older host scripts omit entry, implying the legacy single-file launcher. */
export function readWindowsMurcottdSlotEntry(
  output: string,
  host: RemoteHostPlatform,
  slotDir: string
): string {
  return (
    readMurcottdWindowsEncodedAnswer(output, MURCOTTD_WINDOWS_ENTRY_MARKER) ??
    joinRemotePath(host, slotDir, 'murcottd.js')
  )
}

export function windowsMurcottdLaunchCommand(
  host: RemoteHostPlatform,
  spec: MurcottdLaunchSpec,
  slotRuntime: string,
  slotEntry = joinRemotePath(host, spec.remoteInstallDir, 'murcottd.js')
): string {
  const dir = spec.remoteInstallDir
  return murcottdWindowsNodeCommandLine(slotRuntime, [
    ...(slotEntry ? [slotEntry] : []),
    WINDOWS_BREAKAWAY_LAUNCH_FLAG,
    // CREATE_ALWAYS removes stale readiness before the launcher returns.
    WINDOWS_BREAKAWAY_STDOUT_FLAG,
    joinRemotePath(host, dir, MURCOTTD_READINESS_FILENAME),
    WINDOWS_BREAKAWAY_STDERR_FLAG,
    joinRemotePath(host, dir, MURCOTTD_LOG_FILENAME),
    // Preserve previous stderr for crash diagnosis across restart.
    WINDOWS_BREAKAWAY_STDERR_KEEP_PREVIOUS_FLAG,
    WINDOWS_BREAKAWAY_PROCESS_FILE_FLAG,
    joinRemotePath(host, dir, MURCOTTD_WINDOWS_PROCESS_FILENAME),
    WINDOWS_BREAKAWAY_ENV_FLAG,
    `MURCOTT_VERSION=${spec.fullVersion}`,
    WINDOWS_BREAKAWAY_ENV_FLAG,
    `MURCOTT_USER_DATA=${spec.userDataDir}`,
    ...murcottdManagedLaunchEnv(spec).flatMap(([name, value]) => [
      WINDOWS_BREAKAWAY_ENV_FLAG,
      `${name}=${value}`
    ]),
    MURCOTTD_WINDOWS_BREAKAWAY_CONTRACT.argsFlag,
    '--json',
    '--bind',
    spec.bindHost,
    '--port',
    String(spec.port)
  ])
}

export function hasWindowsMurcottdLaunchReport(output: string): boolean {
  return parseWindowsBreakawayLaunchReport(MURCOTTD_WINDOWS_BREAKAWAY_CONTRACT, output) !== null
}

/** Return launched PID or surface native-breakaway refusal/failure. */
export function readWindowsMurcottdLaunchReport(output: string): number {
  const report = parseWindowsBreakawayLaunchReport(MURCOTTD_WINDOWS_BREAKAWAY_CONTRACT, output)
  if (report?.method === 'breakaway') {
    return report.pid
  }
  if (report?.method === 'unavailable') {
    throw new MurcottdWindowsLaunchRefusedError(
      report.step ? `${report.reason} at ${report.step}` : report.reason
    )
  }
  if (report?.method === 'failed') {
    throw new MurcottdWindowsLaunchFailedError(
      `${report.reason}${report.step ? ` at ${report.step}` : ''} (code ${String(report.code ?? 0)})`
    )
  }
  throw new Error("murcottd's Windows launcher did not start the candidate: no launch report.")
}
