import {
  findTransport,
  PRIMARY_RUNTIME_METADATA_FILE,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import {
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MURCOTTD_LOCK_FILE_NAME } from '../../murcottd/instance-lock/murcottd-instance-lock'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  MURCOTTD_PID_FILENAME,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './murcottd-remote-host-support'
import {
  MURCOTTD_LAUNCH_REUSED_MARKER,
  posixLaunchBootIdentityAssignment,
  posixMachineIdAssignment,
  posixSlotServerArgsMatchShellFunction,
  writeMurcottdPidAtomicallyCommand
} from './murcottd-remote-pid-marker'

export const MURCOTTD_RUNTIME_METADATA_MAX_BYTES = 64 * 1024

export function parseEndpointPort(
  endpoint: string | null | undefined,
  options: { websocketOnly?: boolean } = {}
): number | null {
  if (!endpoint) {
    return null
  }
  try {
    const url = new URL(endpoint)
    const isWs = url.protocol === 'ws:' || url.protocol === 'wss:'
    const isHttp = url.protocol === 'http:' || url.protocol === 'https:'
    if (!isWs && (options.websocketOnly || !isHttp)) {
      return null
    }
    const port = url.port
      ? Number(url.port)
      : url.protocol === 'ws:' || url.protocol === 'http:'
        ? 80
        : 443
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
  } catch {
    return null
  }
}

function isTransportEntry(value: unknown): value is RuntimeMetadata['transports'][number] {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    'endpoint' in value &&
    typeof value.endpoint === 'string'
  )
}

function isRuntimeMetadataRecord(value: unknown): value is RuntimeMetadata {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  if (!('pid' in value) || typeof value.pid !== 'number') {
    return false
  }
  if ('transports' in value && value.transports !== undefined) {
    return Array.isArray(value.transports) && value.transports.every(isTransportEntry)
  }
  return 'transport' in value && isTransportEntry(value.transport)
}

/** Extracts a runtime's pid, runtimeId, and websocket port from `murcott-runtime.json`. */
export function parseMurcottdRuntimeMetadataEndpoint(
  raw: string,
  expectedRuntimeId?: string | null
): { pid: number; port: number; runtimeId: string | null } | null {
  if (!raw.trim() || Buffer.byteLength(raw, 'utf8') > MURCOTTD_RUNTIME_METADATA_MAX_BYTES) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRuntimeMetadataRecord(parsed) || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) {
    return null
  }
  const runtimeId =
    typeof parsed.runtimeId === 'string' && parsed.runtimeId ? parsed.runtimeId : null
  if (expectedRuntimeId && runtimeId !== expectedRuntimeId) {
    return null
  }
  const ws = findTransport(parsed, 'websocket')
  const port = parseEndpointPort(ws?.endpoint, { websocketOnly: true })
  return port === null ? null : { pid: parsed.pid, port, runtimeId }
}

export function parseLaunchMarkerPid(output: string, marker: string): number | null {
  const lines = output.split(/\r?\n/u).map((line) => line.trim())
  const idx = lines.lastIndexOf(marker)
  if (idx === -1) {
    return null
  }
  const next = lines[idx + 1] ?? ''
  if (!/^[1-9]\d*$/u.test(next)) {
    return null
  }
  const pid = Number(next)
  return Number.isSafeInteger(pid) ? pid : null
}

export function parseReusedIncumbentPid(output: string): number | null {
  return parseLaunchMarkerPid(output, MURCOTTD_LAUNCH_REUSED_MARKER)
}

/** Shell fragment verifying that `murcottd_mm` (metadata mtime) and `murcottd.lock` match the current incarnation of `pidExpr`. */
export function posixMetadataIncarnationCheckShell(
  host: RemoteHostPlatform,
  pidExpr: string,
  lockPath: string
): string {
  return host.os === 'darwin'
    ? `murcottd_ls=$(TZ=UTC LC_ALL=C ps -o lstart= -p ${pidExpr} 2>/dev/null | sed 's/^ *//; s/  */ /g'); ` +
        'murcottd_psec=$(TZ=UTC LC_ALL=C date -j -f "%a %b %e %T %Y" "$murcottd_ls" +%s 2>/dev/null); ' +
        'case "$murcottd_mm:$murcottd_psec" in [0-9]*:[0-9]*) [ "$murcottd_mm" -ge "$((murcottd_psec - 1))" ] || exit 0 ;; *) exit 0 ;; esac; ' +
        `if [ -e ${lockPath} ]; then murcottd_lkp=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ "$murcottd_lkp" = ${pidExpr} ] || exit 0; fi;`
    : 'murcottd_bt=$(while read -r murcottd_k murcottd_v _; do [ "$murcottd_k" = "btime" ] && { printf "%s" "$murcottd_v"; break; }; done < /proc/stat 2>/dev/null); ' +
        `murcottd_pt=$(murcottd_ps=$(cat "/proc/${pidExpr.replace(/^"|"$/gu, '')}/stat" 2>/dev/null) && printf "%s\\n" "\${murcottd_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ murcottd_p20 _ && printf "%s" "$murcottd_p20"; }); ` +
        'murcottd_hz=$(getconf CLK_TCK 2>/dev/null); case "$murcottd_hz" in "" | 0* | *[!0-9]*) murcottd_hz=100 ;; esac; ' +
        'case "$murcottd_mm:$murcottd_bt:$murcottd_pt" in [0-9]*:[0-9]*:[0-9]*) murcottd_psec=$((murcottd_bt + murcottd_pt / murcottd_hz)); [ "$murcottd_mm" -ge "$((murcottd_psec - 1))" ] || exit 0 ;; *) exit 0 ;; esac; ' +
        `if [ -e ${lockPath} ]; then ` +
        `murcottd_lkp=$(sed -n 's/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ "$murcottd_lkp" = ${pidExpr} ] || exit 0; ` +
        `murcottd_lkt=$(sed -n 's/.*"linuxStartTicks"[[:space:]]*:[[:space:]]*"\\([0-9]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); [ -z "$murcottd_lkt" ] || [ "$murcottd_lkt" = "$murcottd_pt" ] || exit 0; ` +
        `murcottd_lkb=$(sed -n 's/.*"bootId"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); murcottd_cb=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null); [ -z "$murcottd_lkb" ] || { [ -n "$murcottd_cb" ] && [ "$murcottd_lkb" = "$murcottd_cb" ]; } || exit 0; ` +
        `murcottd_lkn=$(sed -n 's/.*"linuxPidNs"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p' ${lockPath} 2>/dev/null | head -n 1); murcottd_cn=$(readlink /proc/self/ns/pid 2>/dev/null); murcottd_cn=\${murcottd_cn#*:}; [ -z "$murcottd_lkn" ] || { [ -n "$murcottd_cn" ] && [ "$murcottd_lkn" = "$murcottd_cn" ]; } || exit 0; fi;`
}

/** Reads `murcott-runtime.json` only after proving `pid` is a live server for this slot and its current incarnation owns the metadata snapshot. */
export function posixLiveSlotMetadataCommand(input: {
  host: RemoteHostPlatform
  userDataDir: string
  remoteInstallDir: string
  pid: number
  legacyNodePath?: string
}): string {
  const metadataPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const lockPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, MURCOTTD_LOCK_FILE_NAME)
  )
  const launcher = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MURCOTTD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MURCOTTD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MURCOTTD_STANDALONE_POSIX_EXECUTABLE)
  )
  const statStampExpr =
    input.host.os === 'darwin'
      ? `stat -f "%m:%i" ${metadataPath} 2>/dev/null`
      : `stat -c "%Y:%i" ${metadataPath} 2>/dev/null`
  const pid = String(input.pid)
  return [
    `[ -r ${metadataPath} ] || exit 0;`,
    `murcottd_st1=$(${statStampExpr}); [ -n "$murcottd_st1" ] || exit 0;`,
    `murcottd_raw=$(head -c ${MURCOTTD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null) || exit 0;`,
    `murcottd_st2=$(${statStampExpr}); [ "$murcottd_st1" = "$murcottd_st2" ] || exit 0;`,
    'murcottd_mm=${murcottd_st1%%:*};',
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `murcottd_launcher=${launcher}; murcottd_server=${server}; murcottd_standalone=${standalone}; murcottd_legacy_rt=${quotePosixShell(input.legacyNodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction(),
    `murcottd_alive ${pid} && murcottd_ma=$(murcottd_args ${pid}) && murcottd_matches_args "$murcottd_ma" || exit 0;`,
    posixMetadataIncarnationCheckShell(input.host, pid, lockPath),
    'printf "%s\\n" "$murcottd_raw"'
  ].join(' ')
}

/** Repairs a missing/stale `.murcottd-pid` while holding the slot launch mutex and revalidating ownership. */
export function posixRepairVerifiedSlotPidCommand(input: {
  host: RemoteHostPlatform
  userDataDir: string
  remoteInstallDir: string
  pid: number
  runtimeId: string
  legacyNodePath?: string
}): string {
  const pidPath = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MURCOTTD_PID_FILENAME)
  )
  const metadataPath = quotePosixShell(
    joinRemotePath(input.host, input.userDataDir, PRIMARY_RUNTIME_METADATA_FILE)
  )
  const lockBase = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, '.murcottd-launch.lock')
  )
  const launcher = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MURCOTTD_LAUNCHER_FILENAME)
  )
  const server = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MURCOTTD_SERVER_ENTRY_FILENAME)
  )
  const standalone = quotePosixShell(
    joinRemotePath(input.host, input.remoteInstallDir, MURCOTTD_STANDALONE_POSIX_EXECUTABLE)
  )
  const pid = String(input.pid)
  return [
    `murcottd_pid=${pidPath}; murcottd_llock=${lockBase}; murcottd_ldir="$murcottd_llock.d";`,
    `[ "$(cat "$murcottd_pid" 2>/dev/null)" = ${pid} ] && exit 0;`,
    posixProcessAliveShellFunction(),
    posixProcessArgsShellFunction(),
    `murcottd_launcher=${launcher}; murcottd_server=${server}; murcottd_standalone=${standalone}; murcottd_legacy_rt=${quotePosixShell(input.legacyNodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction(),
    `${posixLaunchBootIdentityAssignment(input.host)} murcottd_lnode=$(uname -n 2>/dev/null || :);`,
    posixMachineIdAssignment(input.host),
    'murcottd_lid=${murcottd_lmid:-$murcottd_lnode};',
    'murcottd_self_start=$(if murcottd_ps=$(cat "/proc/$$/stat" 2>/dev/null); then printf "%s\\n" "${murcottd_ps##*") "}" | { read -r _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ _ murcottd_p20 _ && printf "%s" "$murcottd_p20"; }; else TZ=UTC LC_ALL=C ps -o lstart= -p "$$" 2>/dev/null; fi);',
    'murcottd_otag=$(printf "%s" "${murcottd_lid:-local}_${murcottd_lboot:-noboot}" | tr -c "A-Za-z0-9_-" "_");',
    'murcottd_ofile="owner.r_${murcottd_otag}.$$"; murcottd_ltmp="$murcottd_llock.rtmp.${murcottd_otag}.$$"; murcottd_lheld=0; murcottd_flk=;',
    'trap \'rm -f "$murcottd_ltmp" 2>/dev/null; if [ "$murcottd_lheld" = 1 ]; then rm -f "$murcottd_ldir/$murcottd_ofile" 2>/dev/null; rmdir "$murcottd_ldir" 2>/dev/null; fi; exec 9>&- 2>/dev/null\' EXIT;',
    ...(input.host.os === 'darwin'
      ? []
      : [
          'if command -v flock >/dev/null 2>&1 && { command exec 9>>"$murcottd_llock.flk"; } 2>/dev/null; then murcottd_fe=$(LC_ALL=C flock -x -n 9 2>&1); murcottd_fr=$?; if [ "$murcottd_fr" -eq 0 ]; then murcottd_flk=flock; elif [ "$murcottd_fr" -eq 1 ] && [ -z "$murcottd_fe" ]; then exit 0; else exec 9>&-; fi; fi;'
        ]),
    'if mkdir "$murcottd_ldir" 2>/dev/null; then',
    'if ( umask 077; printf "%s\\n%s\\n%s\\n%s\\n" "$murcottd_lboot" "$murcottd_self_start" "$murcottd_lid" "$murcottd_flk" > "$murcottd_ltmp" ) 2>/dev/null && { ln "$murcottd_ltmp" "$murcottd_ldir/$murcottd_ofile" 2>/dev/null || { [ ! -e "$murcottd_ldir/$murcottd_ofile" ] && command mv "$murcottd_ltmp" "$murcottd_ldir/$murcottd_ofile" 2>/dev/null; }; }; then',
    'rm -f "$murcottd_ltmp" 2>/dev/null; murcottd_oc=$(ls -1 "$murcottd_ldir" 2>/dev/null | grep -c "^owner\\.");',
    'if [ "${murcottd_oc:-0}" -eq 1 ] && [ -e "$murcottd_ldir/$murcottd_ofile" ]; then murcottd_lheld=1;',
    `murcottd_rpb=$(head -n 1 "$murcottd_pid-boot" 2>/dev/null); murcottd_rm=$(head -c ${MURCOTTD_RUNTIME_METADATA_MAX_BYTES + 1} ${metadataPath} 2>/dev/null);`,
    'murcottd_rm_pid=$(printf "%s\\n" "$murcottd_rm" | sed -n \'s/.*"pid"[[:space:]]*:[[:space:]]*\\([1-9][0-9]*\\).*/\\1/p\' | head -n 1);',
    `if [ "$(cat "$murcottd_pid" 2>/dev/null)" != ${pid} ] && { [ -z "$murcottd_rpb" ] || [ "$murcottd_rpb" = "$murcottd_lboot" ]; } && [ "$murcottd_rm_pid" = ${pid} ] && printf "%s\\n" "$murcottd_rm" | grep -qF ${quotePosixShell(`"${input.runtimeId}"`)} && murcottd_alive ${pid} && murcottd_ma=$(murcottd_args ${pid}) && murcottd_matches_args "$murcottd_ma"; then`,
    `( umask 077; ${writeMurcottdPidAtomicallyCommand(pid, '$murcottd_pid')} ); fi;`,
    'else rm -f "$murcottd_ldir/$murcottd_ofile" 2>/dev/null; rmdir "$murcottd_ldir" 2>/dev/null; fi;',
    'else rm -f "$murcottd_ltmp" 2>/dev/null; rmdir "$murcottd_ldir" 2>/dev/null; fi; fi'
  ].join(' ')
}
