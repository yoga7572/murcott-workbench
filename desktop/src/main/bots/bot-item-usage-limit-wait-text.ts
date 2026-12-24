// What an item says while its workers are stopped on their usage limit.
import { tuiAgentDisplayName } from '../../shared/agent-launch/catalog/tui-agent-display-names'
import type { UsageLimitStop } from '../../shared/bots/bot-usage-limit-stop'

/** A session's stop: its agent, when it ends (Murcott's continue, else the reset) and whether Murcott
 *  continues it. Its time is null when nobody said one. */
export type BotUsageLimitCut = UsageLimitStop & { agent: string }

/** Its time for comparing: one that nobody said comes after every other. */
export const usageLimitCutTime = (cut: BotUsageLimitCut): number =>
  cut.at ?? Number.POSITIVE_INFINITY

/** What an item waits on when every live worker (by its session) is stopped; null when one isn't, or
 *  none is live. */
export function botItemUsageLimitWaitText(
  liveSessions: readonly (string | null)[],
  cuts: ReadonlyMap<string, BotUsageLimitCut>,
  locale?: string
): string | null {
  const stops = liveSessions.map((id) => (id === null ? undefined : cuts.get(id)))
  if (stops.length === 0 || stops.some((stop) => stop === undefined)) {
    return null
  }
  const soonest = stops.reduce((a, b) => (usageLimitCutTime(b!) < usageLimitCutTime(a!) ? b : a))!
  const agent = tuiAgentDisplayName(soonest.agent) ?? soonest.agent
  if (soonest.at === null) {
    return `${agent} usage limit reached`
  }
  const when = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(soonest.at))
  return soonest.auto ? `${agent} continues ${when}` : `${agent} usage resets ${when}`
}
