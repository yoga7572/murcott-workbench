// Redirect detached candidate stdout to its version directory so readiness does not hold SSH open.
import type { MurcottdLaunchEnvEntry } from './murcottd-host-transport'
import {
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  remoteBasename,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { MURCOTTD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/murcottd-server-launch-env'
import {
  assertPosixMurcottdHost as assertPosixHost,
  MURCOTTD_LOG_FILENAME,
  MURCOTTD_PID_FILENAME,
  MURCOTTD_LAUNCH_MACHINE_COMMAND,
  MURCOTTD_PID_MACHINE_FILENAME,
  MURCOTTD_READINESS_FILENAME,
  MURCOTTD_READINESS_MAX_BYTES,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './murcottd-remote-host-support'
import {
  MURCOTTD_LAUNCH_SPAWNED_MARKER,
  posixSlotProcessScanShellFunction,
  posixWaitForSlotExecCommand,
  writeMurcottdPidAtomicallyCommand
} from './murcottd-remote-pid-marker'
import { buildCompactSlotLaunchGuard } from './murcottd-cross-ns-probe'
import type { ServeReadiness } from '../../server/serve-readiness'
import { selectMurcottdSlotRuntimeCommand } from './murcottd-remote-runtime'
import { MURCOTTD_STOP_REQUEST_FILENAME } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import { murcottdWindowsSlotOpCommand } from './murcottd-remote-windows-node'
import {
  captureMurcottdLaunchSshSessionCommand,
  recordsMurcottdLaunchSshSession,
  writeMurcottdLaunchSshSessionCommand
} from './murcottd-launch-ssh-session'
import {
  murcottdLaunchSshAuthSockParts,
  type PreparedLaunchSshAuthSock
} from './murcottd-ssh-auth-sock'
import {
  MURCOTTD_E2E_IDLE_TIMEOUT_ENV,
  readMurcottdE2EIdleTimeoutMs
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-idle-exit'
import { MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/murcottd-managed-launch-env'

export type MurcottdLaunchSpec = {
  remoteInstallDir: string
  nodePath: string
  fullVersion: string
  /** Shared across versions; rollback requires a snapshot. */
  userDataDir: string
  bindHost: string
  port: number
  /** Shared activation fence; managed SSH launches may idle out. */
  activationRoot: string
}

/** Older murcottd versions ignore these launch variables. */
export function murcottdManagedLaunchEnv(
  spec: MurcottdLaunchSpec,
  env: NodeJS.ProcessEnv = process.env
): [string, string][] {
  const e2eTimeout = readMurcottdE2EIdleTimeoutMs(env)
  return [
    [MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV, spec.activationRoot],
    ...(e2eTimeout === null
      ? []
      : [[MURCOTTD_E2E_IDLE_TIMEOUT_ENV, String(e2eTimeout)] satisfies [string, string]])
  ]
}

/** WSL without systemd kills nohup children with wsl.exe --exec; use a separate session. */
export type MurcottdLaunchDetach = 'nohup' | 'setsid'

/** Halving V8's 16 MB semi-spaces saves ~30 MB idle RSS; a CLI flag because the heap cannot be resized later. */
export const MURCOTTD_RUNTIME_V8_FLAGS = '--max-semi-space-size=8'

/** Pass bind explicitly so launch policy cannot change with installed-version defaults. */
export function murcottdLaunchCommand(
  host: RemoteHostPlatform,
  spec: MurcottdLaunchSpec,
  detach: MurcottdLaunchDetach = 'nohup',
  hostEnv: readonly MurcottdLaunchEnvEntry[] = [],
  options: { preparedSshAuthSock?: PreparedLaunchSshAuthSock | null } = {}
): string {
  assertPosixHost(host)
  const authSock = murcottdLaunchSshAuthSockParts(options.preparedSshAuthSock)
  // Relative artifact paths + single shell variables ($murcottd_sd/$murcottd_ud) keep long paths O(1) inside WSL command budgets.
  const dir = '"$murcottd_sd"'
  const readiness = quotePosixShell(MURCOTTD_READINESS_FILENAME)
  const log = quotePosixShell(MURCOTTD_LOG_FILENAME)
  const pidFile = '"$murcottd_pid"'
  const entry = `"$murcottd_sd/${MURCOTTD_LAUNCHER_FILENAME}"`
  const standalone = `"$murcottd_sd/${MURCOTTD_STANDALONE_POSIX_EXECUTABLE}"`
  const baseDir = remoteDirname(spec.remoteInstallDir, host)
  // Tighten only the managed root, never an unrelated custom-slot parent.
  const privateDirs = [
    ...(remoteBasename(baseDir, host) === RELAY_REMOTE_DIR ? [quotePosixShell(baseDir)] : []),
    dir
  ]
  // Capture in the launching shell; detached subshell variables do not return here.
  const recordSession = detach === 'nohup' && recordsMurcottdLaunchSshSession(host)
  const launchEnv = [
    `MURCOTT_VERSION=${quotePosixShell(spec.fullVersion)}`,
    'MURCOTT_USER_DATA="$murcottd_ud"',
    ...murcottdManagedLaunchEnv(spec).map(([name, value]) => `${name}=${quotePosixShell(value)}`)
  ]
  const selectRt = selectMurcottdSlotRuntimeCommand(host, spec.remoteInstallDir, spec.nodePath, {
    dirVar: 'murcottd_sd'
  })
  return [
    `murcottd_sd=${quotePosixShell(spec.remoteInstallDir.replace(/\/+$/, '') || '/')}; murcottd_ud=${quotePosixShell(spec.userDataDir.replace(/\/+$/, '') || '/')}; murcottd_pid="$murcottd_sd/${MURCOTTD_PID_FILENAME}"; murcottd_pick_rt() { ${selectRt}; };`,
    buildCompactSlotLaunchGuard(host, spec),
    `murcottd_wait_exec() { ${posixWaitForSlotExecCommand('"$1"')} }; { chmod 700 ${privateDirs.join(' ')} 2>/dev/null || :; } && cd ${dir} && murcottd_pick_rt &&`,
    `if [ -x ${standalone} ]; then murcottd_launch_entry=; murcottd_launch_v8_flags=; else murcottd_launch_entry=${entry}; murcottd_launch_v8_flags=${quotePosixShell(MURCOTTD_RUNTIME_V8_FLAGS)}; fi &&`,
    '{ murcottd_lock_claim "$murcottd_ldir" || murcottd_guard_abort M3; } &&',
    // Atomically stage and replace boot ownership markers before truncating readiness or spawning, restoring original data-root marker on failure.
    '{ if [ -n "$murcottd_lboot" ]; then murcottd_dbt="$murcottd_data_boot.tmp.$$"; murcottd_pbt="$murcottd_pid-boot.tmp.$$"; murcottd_dbb="$murcottd_data_boot.bak.$$"; ' +
      'mkdir -p "$murcottd_ud" 2>/dev/null && [ ! -d "$murcottd_data_boot" ] && [ ! -d "$murcottd_pid-boot" ] && { [ ! -e "$murcottd_data_boot" ] || ln "$murcottd_data_boot" "$murcottd_dbb" 2>/dev/null || cp -p "$murcottd_data_boot" "$murcottd_dbb" 2>/dev/null; } && ' +
      'printf "%s\\n" "$murcottd_lboot" > "$murcottd_dbt" 2>/dev/null && printf "%s\\n%s\\n%s\\n" "$murcottd_lboot" "$murcottd_lmid" "${murcottd_flk:+pre:$murcottd_flk}" > "$murcottd_pbt" 2>/dev/null && ' +
      'command mv -f "$murcottd_dbt" "$murcottd_data_boot" 2>/dev/null && ' +
      '{ { command mv -f "$murcottd_pbt" "$murcottd_pid-boot" 2>/dev/null && { rm -f "$murcottd_dbb" 2>/dev/null || :; }; } || { if [ -e "$murcottd_dbb" ]; then command mv -f "$murcottd_dbb" "$murcottd_data_boot" 2>/dev/null; else rm -f "$murcottd_data_boot" 2>/dev/null; fi; false; }; }; ' +
      'else rm -f "$murcottd_pid-boot" "$murcottd_data_boot" 2>/dev/null; fi; } &&',
    `: > ${readiness} && chmod 600 ${readiness} && { chmod 600 ${pidFile} ${log} 2>/dev/null || :; } && rm -f ${quotePosixShell(MURCOTTD_STOP_REQUEST_FILENAME)} || exit 1;`,
    // Record the launching machine right before spawning; absent boot_id on macOS leaves it empty.
    `{ ${MURCOTTD_LAUNCH_MACHINE_COMMAND};}>"$murcottd_pid${MURCOTTD_PID_MACHINE_FILENAME.slice(MURCOTTD_PID_FILENAME.length)}" 2>/dev/null;`,
    ...(recordSession ? [captureMurcottdLaunchSshSessionCommand()] : []),
    ...authSock.sync,
    // A failed write must not leave the previous run's PID to be judged instead (#51014). Not in the
    // && chain: nohup backgrounds that whole chain, where this would race the PID write below.
    `rm -f ${pidFile};`,
    ...(detach === 'setsid'
      ? setsidLaunchTail(spec, readiness, log, pidFile, launchEnv, hostEnv)
      : [
          // Open redirects under 077 before restoring daemon login umask; child clears pre:flock while holding FD 9, then closes FD 9 before exec.
          `{ trap - EXIT INT TERM && murcottd_fin_boot && exec 9>&- && umask "$murcottd_login_umask" && ${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS &&`,
          ...authSock.exportEnv,
          ...launchEnv,
          // exec keeps $! equal to runtime PID; in-place launcher loading also preserves older clients’ argv checks.
          'exec nohup "$murcottd_runtime" $murcottd_runtime_flags $murcottd_launch_v8_flags ${murcottd_launch_entry:+"$murcottd_launch_entry"}',
          `--json --bind ${quotePosixShell(spec.bindHost)} --port ${String(spec.port)};`,
          `} > ${readiness} 2>> ${log} < /dev/null & murcottd_bg=$!; printf "%s\\n%s\\n" ${MURCOTTD_LAUNCH_SPAWNED_MARKER} "$murcottd_bg";`,
          `if ${writeMurcottdPidAtomicallyCommand('"$murcottd_bg"', '$murcottd_pid')}; then {`,
          'murcottd_wait_exec "$murcottd_bg";',
          ...(recordSession
            ? [`${writeMurcottdLaunchSshSessionCommand(host, spec.userDataDir)} &&`]
            : []),
          `cat ${pidFile}; }; else murcottd_wait_exec "$murcottd_bg"; false; fi`
        ])
  ].join(' ')
}

// Any stripped BUN_OPTIONS sets the boolean skip signal without shell flag matching.
const PRESERVE_STRIPPED_BUN_CA_POLICY_SH =
  '{ [ -z "${BUN_OPTIONS:-}" ] || export MURCOTT_OS_CA_POLICY_SET=1; }'

/** setsid -f exits its parent, so the exec child records $$; BusyBox uses background setsid without -f. */
function setsidLaunchTail(
  spec: MurcottdLaunchSpec,
  readiness: string,
  log: string,
  pidFile: string,
  launchEnv: readonly string[],
  hostEnv: readonly MurcottdLaunchEnvEntry[]
): string[] {
  return [
    'murcottd_attempt="$(date +%s).$$"; murcottd_ticket="$murcottd_llock.ticket.$murcottd_attempt"; murcottd_spid="$murcottd_llock.spid.$murcottd_attempt"; rm -f "$murcottd_spid" "$murcottd_spid.tmp" 2>/dev/null; : > "$murcottd_ticket" || exit 1;',
    ...launchEnv,
    // Only WSL setsid launches receive this marker.
    `${MURCOTTD_WSL_HOST_ENV}=1`,
    ...hostEnv.map(launchEnvAssignment),
    'sh -c \'murcottd_detach() { if setsid -f true >/dev/null 2>&1; then setsid -f "$@"; ' +
      'else setsid "$@" & fi; }; murcottd_detach "$@"\' murcottd-detach',
    // Detached child writes its PID, finalizes .murcottd-pid-boot while still holding FD 9, then closes FD 9 before exec.
    'sh -c \'[ -e "$3" ] || exit 1; echo $$ > "$1.tmp" && mv -f "$1.tmp" "$1" && [ -e "$3" ] && ' +
      '{ [ -z "$4" ] || [ "$6" != flock ] || { printf "%s\\n%s\\n" "$4" "$5" > "$7.tmp.$$" 2>/dev/null && command mv -f "$7.tmp.$$" "$7" 2>/dev/null || { rm -f "$7.tmp.$$" 2>/dev/null; false; }; }; } && ' +
      'exec 9>&- && umask "$2" && shift 7 && ' +
      `${PRESERVE_STRIPPED_BUN_CA_POLICY_SH} && unset BUN_BE_BUN BUN_OPTIONS && exec "$@"' murcottd-launch "$murcottd_spid"`,
    '"$murcottd_login_umask" "$murcottd_ticket" "$murcottd_lboot" "$murcottd_lmid" "$murcottd_flk" "$murcottd_pid-boot" "$murcottd_runtime" $murcottd_runtime_flags $murcottd_launch_v8_flags ${murcottd_launch_entry:+"$murcottd_launch_entry"}',
    `--json --bind ${quotePosixShell(spec.bindHost)} --port ${String(spec.port)} > ${readiness} 2>> ${log} < /dev/null && { printf "%s\\n" ${MURCOTTD_LAUNCH_SPAWNED_MARKER};`,
    'murcottd_send=$(($(date +%s) + 5)); while [ ! -s "$murcottd_spid" ] && [ "$(date +%s)" -lt "$murcottd_send" ]; do murcottd_wstep; done; ' +
      'if [ ! -s "$murcottd_spid" ]; then rm -f "$murcottd_ticket" 2>/dev/null; sleep 0.05 2>/dev/null || :; ' +
      'murcottd_bg=$(cat "$murcottd_spid" 2>/dev/null); rm -f "$murcottd_spid" 2>/dev/null; ' +
      `case "$murcottd_bg" in "" | *[!0-9]* ) ;; * ) printf "%s\\n%s\\n" ${MURCOTTD_LAUNCH_SPAWNED_MARKER} "$murcottd_bg"; murcottd_wait_exec "$murcottd_bg" ;; esac; false; ` +
      'else murcottd_bg=$(cat "$murcottd_spid" 2>/dev/null); rm -f "$murcottd_spid" 2>/dev/null; ' +
      `case "$murcottd_bg" in "" | *[!0-9]* ) rm -f "$murcottd_ticket" 2>/dev/null; false;; ` +
      `* ) printf "%s\\n%s\\n" ${MURCOTTD_LAUNCH_SPAWNED_MARKER} "$murcottd_bg"; if ${writeMurcottdPidAtomicallyCommand('"$murcottd_bg"', '$murcottd_pid')}; then murcottd_wait_exec "$murcottd_bg" && { rm -f "$murcottd_ticket" 2>/dev/null; cat ${pidFile}; }; ` +
      'else murcottd_wait_exec "$murcottd_bg"; rm -f "$murcottd_ticket" 2>/dev/null; false; fi;; esac; fi; }'
  ]
}

function launchEnvAssignment([name, value, mode]: MurcottdLaunchEnvEntry): string {
  if (mode !== 'keep-existing') {
    return `${assertEnvName(name)}=${quotePosixShell(value)}`
  }
  // Inside "${NAME:-default}" quotes are literal, so only quote-free defaults are expressible.
  if (!/^[A-Za-z0-9._=:,/-]+$/.test(value)) {
    throw new Error(`murcottd_launch_env_default_invalid:${name}`)
  }
  return `${assertEnvName(name)}="\${${name}:-${value}}"`
}

function assertEnvName(name: string): string {
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) {
    throw new Error(`murcottd_launch_env_name_invalid:${name}`)
  }
  return name
}

export function readMurcottdReadinessCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  assertPosixHost(host)
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_READINESS_FILENAME)
  )
  return `head -c ${MURCOTTD_READINESS_MAX_BYTES + 1} ${readiness} 2>/dev/null || true`
}

/** LIVE/DEAD/UNKNOWN distinguish proven state from missing/denied identity probes.
 * No PID or readiness file means NEVER_LAUNCHED, which also proves this slot has no process. */
export function murcottdLivenessProbeCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  if (isWindowsRemoteHost(host)) {
    return murcottdWindowsSlotOpCommand(host, remoteInstallDir, 'liveness', [remoteInstallDir])
  }
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_PID_FILENAME))
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_READINESS_FILENAME)
  )
  const launcher = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_STANDALONE_POSIX_EXECUTABLE)
  )
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    posixProcessArgsShellFunction(),
    // PID reuse needs argv identity; absent ps leaves conservative liveness checks to decide.
    `murcottd_launcher=${launcher}; murcottd_server=${server}; murcottd_standalone=${standalone};`,
    // The probe's own shell, or the shell wrapping it, carries the slot paths in its argv; after a
    // restart either can hold the old PID. A shell elsewhere may be an older launcher's live parent.
    // Match standalone server flag `--json` so BUN_BE_BUN child workers (detached daemon/CLI) never mimic server liveness.
    'murcottd_reused() { { [ "$1" = "$$" ] || [ "$1" = "$PPID" ]; } && return 0; ' +
      'args=$(murcottd_args "$1") && [ -n "$args" ] && ' +
      'case "$args" in *"$murcottd_launcher"* | *"$murcottd_server"* | *"$murcottd_standalone --json"*) return 1;; *) return 0;; esac; };',
    posixSlotProcessScanShellFunction(),
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'case "$pid" in',
    `"" ) if [ -e ${pidFile} ] || [ -e ${readiness} ]; then murcottd_unnamed; else echo ${MURCOTTD_NEVER_LAUNCHED}; fi;;`,
    '*[!0-9]* ) murcottd_unnamed;;',
    '* ) if murcottd_reused "$pid"; then echo DEAD; elif murcottd_alive "$pid"; then echo LIVE; else echo DEAD; fi;;',
    'esac'
  ].join(' ')
}

export const MURCOTTD_NEVER_LAUNCHED = 'NEVER_LAUNCHED'

export type MurcottdLiveness = 'LIVE' | 'DEAD' | 'UNKNOWN' | typeof MURCOTTD_NEVER_LAUNCHED

export function parseMurcottdLiveness(output: string): MurcottdLiveness {
  const value = output.trim().split('\n').pop()?.trim()
  return value === 'LIVE' || value === 'DEAD' || value === MURCOTTD_NEVER_LAUNCHED
    ? value
    : 'UNKNOWN'
}

/** Only DEAD/NEVER_LAUNCHED permit lifecycle changes; UNKNOWN proves nothing. */
export function murcottdLivenessProvenExited(liveness: MurcottdLiveness): boolean {
  return liveness === 'DEAD' || liveness === MURCOTTD_NEVER_LAUNCHED
}

export function murcottdLivenessAnswerBlocksGc(output: string): boolean {
  return murcottdLivenessBlocksGc(parseMurcottdLiveness(output))
}

export function murcottdLivenessBlocksGc(liveness: MurcottdLiveness): boolean {
  return !murcottdLivenessProvenExited(liveness)
}

export type MurcottdReadinessParse =
  | { state: 'ready'; readiness: ServeReadiness }
  | { state: 'pending' }
  | { state: 'malformed'; reason: string }

/** Treat an unfinished last line as pending; polling can race a candidate stdout append. */
export function parseMurcottdReadinessOutput(raw: string): MurcottdReadinessParse {
  if (Buffer.byteLength(raw, 'utf8') > MURCOTTD_READINESS_MAX_BYTES) {
    return { state: 'malformed', reason: 'readiness payload exceeds the 256 KiB limit' }
  }
  const lines = raw.split('\n')
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) {
      continue
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      // Only an unterminated last line can recover from a partial write.
      return index === lines.length - 1
        ? { state: 'pending' }
        : { state: 'malformed', reason: 'readiness line is not valid JSON' }
    }
    if (typeof parsed !== 'object' || parsed === null) {
      continue
    }
    const payload = parsed as { type?: unknown }
    if (payload.type !== 'murcott_server_ready') {
      return {
        state: 'malformed',
        reason: `expected an murcott_server_ready line, got type=${JSON.stringify(payload.type)}`
      }
    }
    return { state: 'ready', readiness: toServeReadiness(payload as Record<string, unknown>) }
  }
  return { state: 'pending' }
}

function toServeReadiness(payload: Record<string, unknown>): ServeReadiness {
  return {
    runtimeId: typeof payload.runtimeId === 'string' ? payload.runtimeId : '',
    boundEndpoint: typeof payload.boundEndpoint === 'string' ? payload.boundEndpoint : null,
    advertisedEndpoint:
      typeof payload.advertisedEndpoint === 'string' ? payload.advertisedEndpoint : null,
    managedWslCliReconciliation:
      payload.managedWslCliReconciliation === 'pending' ||
      payload.managedWslCliReconciliation === 'failed'
        ? payload.managedWslCliReconciliation
        : 'settled',
    pairing: payload.pairing as ServeReadiness['pairing'],
    ...(payload.health ? { health: payload.health as ServeReadiness['health'] } : {})
  }
}
