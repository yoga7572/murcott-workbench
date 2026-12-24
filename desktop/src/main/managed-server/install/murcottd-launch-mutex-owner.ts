import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/**
 * `murcottd_owner_gone`: 0 when the launch-mutex owner file being judged (`$murcottd_of`, PID
 * `$murcottd_lp`, lines `$murcottd_oh` boot, `$murcottd_os` start, `$murcottd_omid` machine, `$murcottd_oflk`
 * flock) provably has no live owner, so the guard may remove it.
 * - An owner of this instance (exact boot line) is judged by its PID and start time alone.
 * - An owner naming this boot and PID-namespace id under another PID 1 start (a restarted instance
 *   that got the ended namespace's id back) is judged by its PID first. If that proves nothing (the
 *   PID now names a process we can't signal, or no start time), the cross-instance rules still
 *   apply: a held flock, an ended namespace, an owner file older than this boot.
 * - Any other owner gets only the cross-instance rules.
 */
export function posixLaunchMutexOwnerGoneFunction(
  host: RemoteHostPlatform,
  fileMtimeExpr: (varName: string) => string
): string {
  const endedNamespace =
    host.os === 'darwin'
      ? []
      : ['murcottd_owner_ns_ended "$murcottd_of" "$murcottd_oh" "$murcottd_omid" && return 0;']
  return [
    'murcottd_owner_gone() {',
    'murcottd_omm=0; { { [ -n "$murcottd_lid" ] && [ "$murcottd_omid" = "$murcottd_lid" ]; } || { [ -z "$murcottd_lmid" ] && murcottd_path_is_local "$murcottd_of"; }; } && murcottd_omm=1;',
    'murcottd_oexact=0; { { [ -n "$murcottd_lboot" ] && [ "$murcottd_oh" = "$murcottd_lboot" ] && [ "$murcottd_omm" = 1 ]; } || { [ -z "$murcottd_lboot" ] && [ -z "$murcottd_oh" ] && murcottd_path_is_local "$murcottd_of"; }; } && murcottd_oexact=1;',
    'if [ "$murcottd_oexact" = 1 ] || { [ "$murcottd_omm" = 1 ] && murcottd_owner_here "$murcottd_oh"; }; then',
    'murcottd_pid_state "$murcottd_lp"; murcottd_lps=$?; [ "$murcottd_lps" -eq 1 ] && return 0;',
    'if [ "$murcottd_lps" -eq 0 ] && [ -n "$murcottd_os" ]; then murcottd_cs=$(murcottd_pstart "$murcottd_lp" 2>/dev/null); [ -n "$murcottd_cs" ] && [ "$murcottd_cs" != "$murcottd_os" ] && return 0; fi;',
    '[ "$murcottd_oexact" = 1 ] && return 1; fi;',
    // Kernel flock spans Linux PID namespaces: holding FD 9 proves a same-kernel local flock owner exited.
    '[ "$murcottd_flk" = flock ] && [ "$murcottd_oflk" = flock ] && [ -n "$murcottd_lboot" ] && [ "${murcottd_oh%:*}" = "${murcottd_lboot%:*}" ] && murcottd_path_is_local "$murcottd_of" && return 0;',
    // Without flock on both sides, a same-kernel owner from an ended WSL PID namespace is still provably gone; otherwise require reboot.
    ...endedNamespace,
    `murcottd_om=$(${fileMtimeExpr('murcottd_of')});`,
    'case "$murcottd_om:$murcottd_bt" in [0-9]*:[0-9]*) [ "$murcottd_om" -lt "$murcottd_bt" ] && murcottd_path_is_local "$murcottd_of" && return 0 ;; esac; return 1; };'
  ].join(' ')
}
