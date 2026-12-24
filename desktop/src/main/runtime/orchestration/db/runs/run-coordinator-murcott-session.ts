import { murcottSessionAddressSql } from '../murcott-session-address-sql'
import type { MurcottSessionId } from '../../../../../shared/agent-session/identity/murcott-session-address'
import type { RunRow } from '../orchestration-records'

type RunCoordinatorMurcottSessionFields = Pick<
  RunRow,
  | 'coordinator_murcott_session_id'
  | 'coordinator_murcott_session_id_generation'
  | 'consumer_generation'
>

/** Count a coordinator session id only at its stamped consumer generation; older writers bump generation without clearing it. */
export function currentRunCoordinatorMurcottSessionId(
  run: RunCoordinatorMurcottSessionFields
): MurcottSessionId | null {
  return run.coordinator_murcott_session_id_generation === run.consumer_generation
    ? run.coordinator_murcott_session_id
    : null
}

/** The same rule in SQL, for a `runs` row named `row` (a table name, alias, or `NEW`). */
export function currentRunCoordinatorMurcottSessionIdSql(row: string): string {
  return `(CASE WHEN ${row}.coordinator_murcott_session_id_generation = ${row}.consumer_generation
    THEN ${row}.coordinator_murcott_session_id END)`
}

/** The coordinator's `murcott_session_id:<id>` address in SQL; NULL when it has no current Murcott session id. */
export function currentRunCoordinatorSessionAddressSql(row: string): string {
  return murcottSessionAddressSql(currentRunCoordinatorMurcottSessionIdSql(row))
}
