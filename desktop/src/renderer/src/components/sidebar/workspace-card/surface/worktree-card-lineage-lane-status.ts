import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import type { SlotException } from '../slots/worktree-card-slot-signal'

// Only the states loud enough to take over a collapsed parent's lane; unread stays on the bold title.
const LANE_URGENCY: Partial<Record<WorktreeStatus, number>> = {
  permission: 0,
  failed: 1,
  limited: 2,
  working: 3,
  monitoring: 4,
  unconfirmed: 5,
  interrupted: 6
}

/** The lane status collapsed descendants would claim: needs you, then failed, then a usage
 *  limit, then working. */
export function lineageLaneStatus(exceptions: readonly SlotException[]): WorktreeStatus | null {
  let best: WorktreeStatus | null = null
  for (const exception of exceptions) {
    const status: WorktreeStatus | null =
      exception.kind === 'needs'
        ? 'permission'
        : exception.kind === 'failed'
          ? 'failed'
          : exception.kind === 'limited'
            ? 'limited'
            : exception.kind === 'working'
              ? exception.monitoring
                ? 'monitoring'
                : 'working'
              : null
    if (status && (best === null || LANE_URGENCY[status]! < LANE_URGENCY[best]!)) {
      best = status
    }
  }
  return best
}

/** The parent's own status, unless a collapsed descendant's is more urgent. */
export function laneStatusWithLineage(
  own: WorktreeStatus,
  lineage: WorktreeStatus | null | undefined
): WorktreeStatus {
  if (!lineage) {
    return own
  }
  const ownUrgency = LANE_URGENCY[own] ?? Number.POSITIVE_INFINITY
  return LANE_URGENCY[lineage]! < ownUrgency ? lineage : own
}
