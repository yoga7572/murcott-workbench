/** macOS pins Local Network attribution at spawn: SSH-launched terminals can lose LAN access after sshd-session exits (#25934; Apple TN3179). Record the nearest session plus start time and matching slot PID; preserve earlier attribution while a live terminal daemon survives murcottd restarts. */
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { MURCOTTD_PID_FILENAME } from './murcottd-remote-host-support'

export const MURCOTTD_LAUNCH_SSH_SESSION_FILENAME = '.murcottd-launch-ssh-session'

const LOCAL_NETWORK_PRIVACY_MAJOR = 15
// Bounds the ancestor walk; real chains are a few processes deep.
const MAX_ANCESTOR_DEPTH = 32

export function recordsMurcottdLaunchSshSession(host: RemoteHostPlatform): boolean {
  return host.os === 'darwin'
}

/** Choose the nearest sshd ancestor, which exits with this session; a listener farther up would remain alive. */
export function murcottdSshSessionAncestorShellFunction(): string {
  return (
    'murcottd_ssh_session() { murcottd_sp=$1; murcottd_si=0; ' +
    `while [ "$murcottd_si" -lt ${MAX_ANCESTOR_DEPTH} ]; do ` +
    'case "$murcottd_sp" in "" | *[!0-9]* | 0 | 1) return 1;; esac; ' +
    'murcottd_sc=$(ps -o comm= -p "$murcottd_sp" 2>/dev/null) || return 1; ' +
    'case "${murcottd_sc##*/}" in sshd*) ' +
    'murcottd_ss=$(ps -o lstart= -p "$murcottd_sp" 2>/dev/null) || return 1; ' +
    // Why unquoted: normalizes lstart's padding so a later read compares equal.
    'echo "$murcottd_sp" $murcottd_ss; return 0;; esac; ' +
    'murcottd_sp=$(ps -o ppid= -p "$murcottd_sp" 2>/dev/null | tr -d " "); ' +
    'murcottd_si=$((murcottd_si + 1)); done; return 1; };'
  )
}

/** Capture before detach without failing launch. */
export function captureMurcottdLaunchSshSessionCommand(): string {
  return (
    `${murcottdSshSessionAncestorShellFunction()} ` +
    'murcottd_session=$(murcottd_ssh_session "$$" 2>/dev/null) || murcottd_session=;'
  )
}

function recordPath(host: RemoteHostPlatform, userDataDir: string): string {
  return quotePosixShell(joinRemotePath(host, userDataDir, MURCOTTD_LAUNCH_SSH_SESSION_FILENAME))
}

/** Return 0 for this root's live daemon, 1 for absence, 2 for unreadable argv; PID files alone may name recycled processes. */
function liveDaemonShellFunction(host: RemoteHostPlatform, userDataDir: string): string {
  const daemonDir = quotePosixShell(joinRemotePath(host, userDataDir, 'daemon'))
  return (
    `murcottd_daemon_live() { murcottd_ddir=${daemonDir}; for murcottd_df in "$murcottd_ddir"/daemon-v*.pid; do ` +
    '[ -f "$murcottd_df" ] || continue; ' +
    'murcottd_dp=$(sed -n \'s/.*"pid":\\([0-9][0-9]*\\).*/\\1/p\' "$murcottd_df" | head -n 1); ' +
    '[ -n "$murcottd_dp" ] || continue; ' +
    'kill -0 "$murcottd_dp" 2>/dev/null || continue; ' +
    'murcottd_da=$(ps -o args= -p "$murcottd_dp" 2>/dev/null); [ -n "$murcottd_da" ] || return 2; ' +
    'case "$murcottd_da" in *daemon-entry*"$murcottd_ddir"* | *"$murcottd_ddir"*daemon-entry*) return 0;; esac; ' +
    'done; return 1; };'
  )
}

/** After recording $!, preserve the live daemon's earlier session; otherwise record this launch's session. */
export function writeMurcottdLaunchSshSessionCommand(
  host: RemoteHostPlatform,
  userDataDir: string
): string {
  const file = recordPath(host, userDataDir)
  return (
    // First-deploy detach may run before murcottd creates its data root.
    `{ murcottd_bg=$!; ( umask 077; mkdir -p ${quotePosixShell(userDataDir)} ); ` +
    `${liveDaemonShellFunction(host, userDataDir)} ` +
    'murcottd_daemon_live; murcottd_dl=$?; ' +
    'if [ "$murcottd_dl" = 0 ]; then ' +
    `murcottd_prev=$(cat ${file}); rm -f ${file}; set -- $murcottd_prev; ` +
    `[ "$#" -lt 3 ] || { shift; ( umask 077; echo "$murcottd_bg" "$@" > ${file} ); }; ` +
    // Unreadable daemon identity leaves attribution unknown, never assigned to this launch.
    `elif [ "$murcottd_dl" = 2 ]; then rm -f ${file}; ` +
    `else rm -f ${file}; [ -z "$murcottd_session" ] || ` +
    `( umask 077; echo "$murcottd_bg" $murcottd_session > ${file} ); fi; :; } 2>/dev/null`
  )
}

export function murcottdLaunchSshSessionProbeCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  userDataDir: string
): string {
  const file = recordPath(host, userDataDir)
  const pidFile = quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_PID_FILENAME))
  return [
    'murcottd_mac=$(sw_vers -productVersion 2>/dev/null) || { echo NOT_APPLICABLE; exit 0; };',
    'murcottd_major=${murcottd_mac%%.*};',
    'case "$murcottd_major" in "" | *[!0-9]*) echo UNVERIFIABLE; exit 0;; esac;',
    `[ "$murcottd_major" -ge ${LOCAL_NETWORK_PRIVACY_MAJOR} ] || { echo NOT_APPLICABLE; exit 0; };`,
    `murcottd_rec=$(cat ${file} 2>/dev/null) || { echo NOT_RECORDED; exit 0; };`,
    `murcottd_pid=$(cat ${pidFile} 2>/dev/null);`,
    'set -- $murcottd_rec;',
    'case "$1:$2" in *[!0-9:]* | :* | *:) echo NOT_RECORDED; exit 0;; esac;',
    '[ "$1" = "$murcottd_pid" ] || { echo NOT_RECORDED; exit 0; };',
    'murcottd_sshd=$2; shift 2; murcottd_want=$*;',
    // A ps that can't list this shell can't prove another process absent.
    'ps -o pid= -p "$$" >/dev/null 2>&1 || { echo UNVERIFIABLE; exit 0; };',
    'murcottd_now=$(ps -o lstart= -p "$murcottd_sshd" 2>/dev/null); murcottd_now=$(echo $murcottd_now);',
    // A reused PID with another start time is a different process: the session is gone.
    'if [ -z "$murcottd_now" ] || [ "$murcottd_now" != "$murcottd_want" ]; then echo EXITED; else echo LIVE; fi'
  ].join(' ')
}

/** `not-recorded` covers older launches and clients: the condition is unknown, never assumed. */
export type MurcottdLaunchSshSession =
  | 'live'
  | 'exited'
  | 'unverifiable'
  | 'not-recorded'
  | 'not-applicable'

export function parseMurcottdLaunchSshSession(output: string): MurcottdLaunchSshSession {
  switch (output.trim().split('\n').pop()?.trim() ?? '') {
    case 'LIVE':
      return 'live'
    case 'EXITED':
      return 'exited'
    case 'NOT_RECORDED':
      return 'not-recorded'
    case 'NOT_APPLICABLE':
      return 'not-applicable'
    default:
      return 'unverifiable'
  }
}
