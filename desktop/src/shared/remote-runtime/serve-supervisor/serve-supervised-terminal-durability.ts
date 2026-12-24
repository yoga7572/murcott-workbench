/** Set by `murcott-shell serve` on its murcottd child: '1' when a service manager supervises it, '' otherwise. */
export const MURCOTT_SERVE_SUPERVISED_ENV = 'MURCOTT_SERVE_SUPERVISED'

/** EX_TEMPFAIL: a supervised murcottd had no terminal daemon, so its terminals would die on restart. */
export const MURCOTTD_EXIT_TERMINALS_NOT_DURABLE = 75
