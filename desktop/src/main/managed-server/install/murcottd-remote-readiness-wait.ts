// Wait on-host in one bounded exec; repeated SSH polling spawned process bursts and triggered Windows EDR.
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  MURCOTTD_PID_FILENAME,
  MURCOTTD_PID_MACHINE_FILENAME,
  MURCOTTD_READINESS_FILENAME,
  MURCOTTD_READINESS_MAX_BYTES,
  MURCOTTD_LAUNCH_MACHINE_COMMAND,
  POSIX_NO_SUCH_PROCESS_CASE
} from './murcottd-remote-host-support'
import {
  parseMurcottdReadinessOutput,
  readMurcottdReadinessCommand,
  type MurcottdReadinessParse
} from './murcottd-remote-launch'
import {
  murcottdWindowsSlotOpCommand,
  readMurcottdWindowsEncodedAnswer
} from './murcottd-remote-windows-node'
import { MURCOTTD_WINDOWS_READINESS_MARKER } from '../host-state/murcottd-windows-host-script'

// Stay below the 30-second exec timeout so waits can answer before channel expiry.
export const MURCOTTD_READINESS_WAIT_MAX_SECONDS = 20

const MURCOTTD_LAUNCH_EXITED_MARKER = 'MURCOTTD_LAUNCH_EXITED'

function posixReadinessWaitCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  waitSeconds: number
): string {
  const file = quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_READINESS_FILENAME))
  const read = `head -c ${MURCOTTD_READINESS_MAX_BYTES + 1} ${file} 2>/dev/null`
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_PID_FILENAME))
  const pidMachine = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_PID_MACHINE_FILENAME)
  )
  return [
    // Fail early only on proven exit from the launching machine; shared homes and unverified PIDs must keep waiting.
    `murcottd_launch_here() { murcottd_recorded=$(cat ${pidMachine} 2>/dev/null) && [ -n "$murcottd_recorded" ] && [ "$murcottd_recorded" = "$(${MURCOTTD_LAUNCH_MACHINE_COMMAND} 2>/dev/null)" ]; };`,
    `murcottd_launch_exited() { murcottd_launch_here || return 1; pid=$(cat ${pidFile} 2>/dev/null); case "$pid" in "" | *[!0-9]*) return 1;; esac;`,
    `probe_error=$(LC_ALL=C kill -0 "$pid" 2>&1) || { case "$probe_error" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 0;; esac; return 1; };`,
    // A zombie has exited too. /proc first (minimal distros ship no ps, #65477); ps on macOS. State follows the last ") ".
    'if murcottd_launch_stat=$(cat "/proc/$pid/stat" 2>/dev/null); then murcottd_launch_stat=${murcottd_launch_stat##*") "};',
    'else murcottd_launch_stat=$(ps -o stat= -p "$pid" 2>/dev/null) || murcottd_launch_stat=; fi;',
    'case "$murcottd_launch_stat" in Z*) return 0;; esac; return 1; };',
    // Probe fractional sleep once; POSIX hosts may support only integer seconds.
    'if sleep 0.05 2>/dev/null; then murcottd_readiness_wait_step=0.05; murcottd_readiness_full_every=5;',
    'else murcottd_readiness_wait_step=1; murcottd_readiness_full_every=1; fi;',
    // Bound elapsed time, not iterations: slow filesystem reads otherwise overrun the client exec deadline.
    `murcottd_readiness_wait_end=$(($(date +%s) + ${waitSeconds})); murcottd_readiness_polls=0;`,
    // Between full checks (every 0.25 s) only a builtin test watches for the file, so polling spawns nothing.
    `while :; do if [ -s ${file} ] || [ $((murcottd_readiness_polls % murcottd_readiness_full_every)) -eq 0 ]; then`,
    '[ "$(date +%s)" -lt "$murcottd_readiness_wait_end" ] || break;',
    `[ "$(${read} | wc -l)" -gt 0 ] && break;`,
    `[ "$(${read} | wc -c)" -gt ${MURCOTTD_READINESS_MAX_BYTES} ] && break;`,
    `murcottd_launch_exited && { echo ${MURCOTTD_LAUNCH_EXITED_MARKER}; break; };`,
    'fi; murcottd_readiness_polls=$((murcottd_readiness_polls + 1)); sleep "$murcottd_readiness_wait_step"; done;',
    `${read} || true`
  ].join(' ')
}

export function murcottdReadinessWaitCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  waitSeconds: number
): string {
  const seconds = Math.max(0, Math.min(MURCOTTD_READINESS_WAIT_MAX_SECONDS, Math.ceil(waitSeconds)))
  if (!isWindowsRemoteHost(host)) {
    return posixReadinessWaitCommand(host, remoteInstallDir, seconds)
  }
  return murcottdWindowsSlotOpCommand(host, remoteInstallDir, 'readiness-wait', [
    joinRemotePath(host, remoteInstallDir, MURCOTTD_READINESS_FILENAME),
    String(MURCOTTD_READINESS_MAX_BYTES),
    String(seconds)
  ])
}

export function parseMurcottdReadinessWaitOutput(
  host: RemoteHostPlatform,
  output: string
): MurcottdReadinessParse {
  return parseMurcottdReadinessOutput(
    isWindowsRemoteHost(host)
      ? (readMurcottdWindowsEncodedAnswer(output, MURCOTTD_WINDOWS_READINESS_MARKER) ?? '')
      : withoutLaunchExitedMarker(output)
  )
}

export function murcottdLaunchExitedDuringWait(host: RemoteHostPlatform, output: string): boolean {
  return !isWindowsRemoteHost(host) && output.startsWith(`${MURCOTTD_LAUNCH_EXITED_MARKER}\n`)
}

function withoutLaunchExitedMarker(output: string): string {
  return output.startsWith(`${MURCOTTD_LAUNCH_EXITED_MARKER}\n`)
    ? output.slice(MURCOTTD_LAUNCH_EXITED_MARKER.length + 1)
    : output
}

export function readMurcottdReadinessNowCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  // Windows host wait with zero delay substitutes for the unavailable head command.
  return isWindowsRemoteHost(host)
    ? murcottdReadinessWaitCommand(host, remoteInstallDir, 0)
    : readMurcottdReadinessCommand(host, remoteInstallDir)
}
