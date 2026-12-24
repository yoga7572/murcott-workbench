import {
  rankWorktreeStatus,
  type AgentPaneActivityFlags,
  type WorktreeStatus
} from '../worktree/row-display/worktree-status-rollup'

/** A bot row shows working, needs you, available (green) or paused (grey), and while none of the first
 *  two holds, that a turn of its own failed or stopped on a usage limit. */
export type BotRowStatus = Extract<
  WorktreeStatus,
  'working' | 'permission' | 'failed' | 'limited' | 'active' | 'inactive'
>

export function foldBotStatus(status: WorktreeStatus, paused: boolean): BotRowStatus {
  if (status === 'permission') {
    return 'permission'
  }
  if (status === 'working' || status === 'monitoring') {
    return 'working'
  }
  if (paused) {
    return 'inactive'
  }
  return status === 'failed' || status === 'limited' ? status : 'active'
}

/** A failure or a usage limit in one chat must not hide live work or a question in another. */
export function rankBotHomeStatus(
  heuristic: WorktreeStatus,
  flags: Partial<AgentPaneActivityFlags>
): WorktreeStatus {
  const live = rankWorktreeStatus(heuristic, { ...flags, hasFailed: false, hasLimited: false })
  if (live === 'permission' || live === 'working' || live === 'monitoring') {
    return live
  }
  return rankWorktreeStatus(heuristic, flags)
}
