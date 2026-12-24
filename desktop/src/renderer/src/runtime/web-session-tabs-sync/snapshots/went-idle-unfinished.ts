import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'

/** Its turn was stopped, or the person saw to its failure. A usage limit that has reset was taken back by
 *  the host alone, and may not have been seen. */
export function wentIdleUnfinished(
  prior: AgentStatusEntry | undefined,
  next: AgentStatusEntry
): boolean {
  const idle = (entry: AgentStatusEntry): boolean =>
    entry.state === 'done' && entry.sessionBoundary === true
  const resetsAt = prior?.mainAgent?.failure?.usageLimit?.resetsAt
  return (
    prior !== undefined &&
    !idle(prior) &&
    idle(next) &&
    (typeof resetsAt !== 'number' || resetsAt > Date.now())
  )
}
