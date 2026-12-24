// SIGKILL skips durable shutdown and instance-lock release; preserve owners that outlast the stop wait.
import {
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  MURCOTTD_READINESS_FILENAME,
  MURCOTTD_READINESS_MAX_BYTES,
  MURCOTTD_PID_FILENAME,
  posixProcessAliveShellFunction,
  posixProcessArgsShellFunction
} from './murcottd-remote-host-support'
import { posixSlotServerArgsMatchShellFunction } from './murcottd-remote-pid-marker'
import {
  MURCOTTD_STOP_REQUEST_FILENAME,
  MURCOTTD_STOP_REQUESTS_CAPABILITY
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import { selectMurcottdSlotRuntimeCommand } from './murcottd-remote-runtime'
import { murcottdWindowsSlotOpCommand } from './murcottd-remote-windows-node'

/** Corroborate the readiness PID before stopping; justLaunched also covers pre-readiness exits. */
export function stopMurcottdCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  options: { waitSeconds: number } & (
    | { justLaunched: true; expectedPid?: number; nodePath?: string }
    | { justLaunched?: false; nodePath: string }
  )
): string {
  if (isWindowsRemoteHost(host)) {
    // Windows termination skips durable shutdown; use the stop-request file.
    return murcottdWindowsSlotOpCommand(host, remoteInstallDir, 'stop', [
      remoteInstallDir,
      String(options.waitSeconds),
      options.justLaunched === true ? '1' : '0'
    ])
  }
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_PID_FILENAME))
  const readiness = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_READINESS_FILENAME)
  )
  const requestFile = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_STOP_REQUEST_FILENAME)
  )
  const readRuntimePid = [
    `const fs = require('node:fs');`,
    `const cap = ${String(MURCOTTD_READINESS_MAX_BYTES)};`,
    `let fd;`,
    `try {`,
    `  fd = fs.openSync(process.argv[1], 'r');`,
    `  const buf = Buffer.alloc(cap);`,
    `  let n = 0;`,
    `  while (n < cap) { const c = fs.readSync(fd, buf, n, cap - n, null); if (c <= 0) break; n += c; }`,
    `  let r = null;`,
    `  for (const line of buf.subarray(0, n).toString('utf8').split('\\n')) {`,
    `    const t = line.trim();`,
    `    if (!t.startsWith('{')) continue;`,
    `    try { const p = JSON.parse(t); if (p && typeof p === 'object' && p.type === 'murcott_server_ready') { r = p; break; } } catch {}`,
    `  }`,
    `  const pid = r?.health?.pid ?? null;`,
    `  if (!Number.isSafeInteger(pid) || pid <= 1) process.exit(1);`,
    `  const mode = r.health?.stopRequests === ${MURCOTTD_STOP_REQUESTS_CAPABILITY} ? 'request' : 'signal';`,
    `  process.stdout.write(String(pid) + ':' + mode);`,
    `} finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }`
  ].join(' ')
  // Legacy AOT binaries parse readiness whole; pipe each candidate line via /dev/stdin without BUN_BE_BUN.
  const aotReadinessFallback = [
    `head -c ${String(MURCOTTD_READINESS_MAX_BYTES)} ${readiness} 2>/dev/null | {`,
    'while IFS= read -r murcottd_rl || [ -n "$murcottd_rl" ]; do',
    // Leading "(" keeps bash 3.2 (macOS /bin/sh) from closing $( at the case pattern's ")".
    `case "$murcottd_rl" in (*'{'*'"type":"murcott_server_ready"'* | *'{'*'"type": "murcott_server_ready"'*)`,
    'printf "%s\\n" "$murcottd_rl" | "$murcottd_runtime" --murcott-internal-child read-readiness-pid /dev/stdin 2>/dev/null && exit 0;;',
    'esac; done; exit 1; }'
  ].join(' ')
  const slotIdentitySetup = [
    posixProcessArgsShellFunction(),
    `murcottd_runtime=$( { ${selectMurcottdSlotRuntimeCommand(host, remoteInstallDir, options.nodePath ?? '')}; } >/dev/null 2>&1 && printf "%s" "$murcottd_runtime" ) || murcottd_runtime=;`,
    `murcottd_launcher=${quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_LAUNCHER_FILENAME))};`,
    `murcottd_server=${quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_SERVER_ENTRY_FILENAME))};`,
    `murcottd_standalone=${quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_STANDALONE_POSIX_EXECUTABLE))};`,
    `murcottd_legacy_rt=${quotePosixShell(options.nodePath ?? '')};`,
    posixSlotServerArgsMatchShellFunction()
  ].join(' ')
  const waitSeconds = Math.max(0, Math.floor(options.waitSeconds))
  // Wait long enough for murcottd's 1s stop-request poll, then fall back to graceful SIGTERM (skipped when waitSeconds <= 1).
  const requestFallbackAt = Math.min(3, Math.max(1, Math.floor(waitSeconds / 2)))
  return [
    posixProcessAliveShellFunction({ refuseUnverifiable: true }),
    `pid=$(cat ${pidFile} 2>/dev/null);`,
    'murcottd_has_pid=1;',
    ...(options.justLaunched && options.expectedPid !== undefined
      ? [
          `if [ -z "$pid" ]; then murcottd_has_pid=0; elif [ "$pid" != ${String(options.expectedPid)} ]; then echo UNKNOWN; exit 0; fi;`,
          `pid=${String(options.expectedPid)};`,
          'murcottd_alive "$pid" || { [ "$murcottd_has_pid" = 1 ] && echo ALREADY_EXITED || echo NO_PID; exit 0; };',
          slotIdentitySetup,
          'murcottd_ma=$(murcottd_args "$pid") && murcottd_matches_args "$murcottd_ma" || { echo UNKNOWN; exit 0; };'
        ]
      : ['case "$pid" in "" | *[!0-9]* ) echo NO_PID; exit 0;; esac;']),
    'stop_mode=signal;',
    // Older launchers recorded a waiting shell, whose exit does not prove runtime exit.
    ...(options.justLaunched
      ? []
      : [
          slotIdentitySetup,
          `runtime_answer=$(cd ${quotePosixShell(remoteInstallDir)} >/dev/null 2>&1 || exit 1; unset BUN_OPTIONS BUN_BE_BUN; ` +
            '[ -n "$murcottd_runtime" ] || exit 1; ' +
            `if [ -f "$(dirname "$murcottd_runtime")/.aot" ] && [ "$(cat "$(dirname "$murcottd_runtime")/.aot" 2>/dev/null)" = "1" ]; then ` +
            `"$murcottd_runtime" --murcott-internal-child read-readiness-pid ${readiness} 2>/dev/null || { ${aotReadinessFallback}; } || { [ -n "$murcottd_legacy_rt" ] && [ -x "$murcottd_legacy_rt" ] && "$murcottd_legacy_rt" -e ${quotePosixShell(readRuntimePid)} ${readiness} 2>/dev/null; }; ` +
            `else BUN_BE_BUN=1 "$murcottd_runtime" -e ${quotePosixShell(readRuntimePid)} ${readiness} 2>/dev/null; fi) || { echo UNKNOWN; exit 0; };`,
          '[ "$pid" = "${runtime_answer%%:*}" ] || { echo UNKNOWN; exit 0; };',
          'stop_mode=${runtime_answer#*:};'
        ]),
    'murcottd_alive "$pid" || { echo ALREADY_EXITED; exit 0; };',
    'murcottd_used_request=0;',
    'if [ "$stop_mode" = request ]; then',
    `if ( umask 077; : > ${requestFile} ) 2>/dev/null; then murcottd_used_request=1;`,
    // Only fall back to SIGTERM after proving the live PID still belongs to this slot.
    'else murcottd_ma=$(murcottd_args "$pid") && murcottd_matches_args "$murcottd_ma" || { murcottd_alive "$pid" || { echo ALREADY_EXITED; exit 0; }; echo UNKNOWN; exit 0; }; kill -TERM "$pid" 2>/dev/null || { echo SIGNAL_FAILED; exit 0; }; fi;',
    'else kill -TERM "$pid" 2>/dev/null || { echo SIGNAL_FAILED; exit 0; }; fi;',
    // Past here the stop may be under way, so a lost or unknown answer must keep the fence.
    'echo SIGNALED;',
    `i=0; while [ "$i" -lt ${String(waitSeconds)} ]; do`,
    `murcottd_alive "$pid" || { [ "$murcottd_used_request" = 1 ] && rm -f ${requestFile} 2>/dev/null || :; [ "$murcottd_has_pid" = 1 ] && echo STOPPED || echo NO_PID; exit 0; };`,
    `if [ "$murcottd_used_request" = 1 ] && [ "$i" -eq ${String(requestFallbackAt)} ] && [ -e ${requestFile} ]; then if murcottd_ma=$(murcottd_args "$pid") && murcottd_matches_args "$murcottd_ma"; then rm -f ${requestFile} 2>/dev/null || :; murcottd_used_request=0; kill -TERM "$pid" 2>/dev/null || :; else murcottd_alive "$pid" || { rm -f ${requestFile} 2>/dev/null || :; [ "$murcottd_has_pid" = 1 ] && echo STOPPED || echo NO_PID; exit 0; }; fi; fi;`,
    'sleep 1; i=$((i + 1)); done;',
    `murcottd_alive "$pid" || { [ "$murcottd_used_request" = 1 ] && rm -f ${requestFile} 2>/dev/null || :; [ "$murcottd_has_pid" = 1 ] && echo STOPPED || echo NO_PID; exit 0; };`,
    'echo STILL_RUNNING'
  ].join(' ')
}

export type MurcottdStopOutcome =
  | 'stopped'
  | 'already-exited'
  | 'no-pid'
  | 'still-running'
  | 'signal-failed'
  /** Windows build lacks graceful stop support. */
  | 'unsupported'
  /** Proven unknown before sending a stop. */
  | 'unknown'
  /** A stop may have been sent; the host may still be changing. */
  | 'unconfirmed'

export function parseMurcottdStopOutcome(output: string): MurcottdStopOutcome {
  const lines = output
    .trim()
    .split(/\r?\n/u)
    .map((line) => line.trim())
  const last = lines.at(-1) ?? ''
  if (last === 'UNKNOWN' && !lines.includes('SIGNALED')) {
    return 'unknown'
  }
  switch (last) {
    case 'STOPPED':
      return 'stopped'
    case 'ALREADY_EXITED':
      return 'already-exited'
    case 'NO_PID':
      return 'no-pid'
    case 'STILL_RUNNING':
      return 'still-running'
    case 'SIGNAL_FAILED':
      return 'signal-failed'
    case 'UNSUPPORTED':
      return 'unsupported'
    default:
      return 'unconfirmed'
  }
}

export function murcottdStopFreedTheHost(outcome: MurcottdStopOutcome): boolean {
  return outcome === 'stopped' || outcome === 'already-exited'
}
