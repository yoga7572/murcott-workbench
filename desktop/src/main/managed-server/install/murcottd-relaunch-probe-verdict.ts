import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Seconds a lock with no endpoint metadata must have stood: a live murcottd starting up publishes well within it. */
export const MURCOTTD_UNPUBLISHED_LOCK_MIN_AGE_SECONDS = 30

/** The data-root probe's known answers; the guard maps anything else to OTHER before it reaches stdout. */
export const MURCOTTD_PROBE_ANSWERS = 'CLEAN | REFUSED | MISSING_SOCK | BAD_META | BUSY | UNKNOWN'

/**
 * Case arms that set `murcottd_local_reboot=1` when the data-root probe proves a slot whose PID marker
 * names another boot or PID namespace has no live owner. Any other answer keeps the guard closed.
 * MISSING_SOCK and BAD_META are what an murcottd killed mid-start or mid-stop leaves (murcottd.lock with
 * no or stale endpoint metadata). Like REFUSED they need that lock's holder proven dead, and the
 * lock must name its PID namespace so the holder is never looked up in ours by PID alone.
 */
export function posixRelaunchProbeVerdictCases(
  host: RemoteHostPlatform,
  fileMtimeExpr: (varName: string) => string
): string {
  const lockHolderDead = 'murcottd_path_is_local "$murcottd_inst_lock" && murcottd_inst_lock_dead'
  const oldLock =
    `murcottd_bm_mt=$(${fileMtimeExpr('murcottd_inst_lock')}) && case "$murcottd_bm_mt" in [0-9]*) ` +
    `[ "$(($(date +%s) - murcottd_bm_mt))" -gt ${MURCOTTD_UNPUBLISHED_LOCK_MIN_AGE_SECONDS} ] ;; *) false ;; esac`
  // REFUSED also passes with no murcottd.lock; the others need a named, dead holder (and BAD_META an old lock).
  const linuxOnly =
    host.os === 'darwin'
      ? ''
      : 'REFUSED | MISSING_SOCK | BAD_META) [ "$murcottd_is_local_fs" = 1 ] && [ "$murcottd_data_root_owned" = 1 ] && ' +
        `if [ -e "$murcottd_inst_lock" ]; then ${lockHolderDead} && { [ "$murcottd_ns_probe" = REFUSED ] || { [ -n "$(murcottd_jstr linuxPidNs "$murcottd_inst_lock")" ] && ` +
        `{ [ "$murcottd_ns_probe" = MISSING_SOCK ] || { ${oldLock}; }; }; }; }; else [ "$murcottd_ns_probe" = REFUSED ]; fi && murcottd_local_reboot=1 ;; `
  const clean =
    'CLEAN) [ "$murcottd_data_root_owned" = 1 ] && { murcottd_rfile_ready || { [ "$murcottd_flk" = flock ] && [ "$murcottd_is_local_fs" = 1 ] && [ -n "$murcottd_lboot" ] && [ "${murcottd_pb%:*}" = "${murcottd_lboot%:*}" ] && { [ "$murcottd_pb_st" = pre:flock ] || case "$murcottd_pm_mt" in [0-9]*) [ "$(($(date +%s) - murcottd_pm_mt))" -ge 300 ] ;; *) false ;; esac; }; }; } && murcottd_local_reboot=1 ;;'
  return `${linuxOnly}${clean}`
}
