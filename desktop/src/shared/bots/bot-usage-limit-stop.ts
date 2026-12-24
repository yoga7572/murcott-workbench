// A bot chat, worker or run stopped on its agent's usage limit, as its host's status feed says it.
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import type { AgentStatusEntry } from '../agent-status/contracts/agent-status-types'
import type { AgentSessionStatusSnapshot } from '../agent-session/view/agent-session-status-snapshot-fold'
import { formatUsageLimitResetClock } from '../agent-session/failures/agent-session-usage-limit'
import type { BotChatTranslate as Translate } from './bot-chat-tree'
import type { BotRowLine } from './bot-row-line'

/** `at`: when Murcott continues it (`auto`), else when the limit resets; null when nobody said. */
export type UsageLimitStop = { at: number; auto: boolean } | { at: null; auto: false }

/** How long a stop Murcott continues keeps showing past its time, while its send waits on a fresh
 *  usage reading or a retry; a chat it has continued drops its cut sooner. */
export const AUTO_CONTINUE_GRACE_MS = 10 * 60_000

/** A session's stop while its limit still holds; a reset already past is no stop. */
export function usageLimitStopOf(
  summary: Pick<AgentSessionStatusSummary, 'usageLimitContinue' | 'usageLimitStop'> | undefined,
  now: number
): UsageLimitStop | null {
  const cut = summary?.usageLimitContinue
  if (!cut) {
    const at = summary?.usageLimitStop?.resetsAt
    return at === undefined || (at !== null && at <= now) ? null : { at, auto: false }
  }
  const stop = {
    at: cut.continueAt ?? cut.resetsAt,
    auto: cut.state === 'scheduled'
  }
  return stop.at + (stop.auto ? AUTO_CONTINUE_GRACE_MS : 0) > now ? stop : null
}

/** A stopped session of the bot's, with the name its row would say. */
export type NamedUsageLimitStop = UsageLimitStop & {
  sessionId: string
  name: string | null
  agent: AgentSessionStatusSummary['agent']
}

/** The same of an agent in a terminal: a host that sends no status for a chat says it on the row of the
 *  terminal the chat speaks through. That row does not name the chat, so neither does the stop. */
export function terminalUsageLimitStop(
  entry: Pick<AgentStatusEntry, 'paneKey' | 'worktreeId' | 'agentType' | 'mainAgent'>,
  now: number
): (NamedUsageLimitStop & { workspaceId: string }) | null {
  const failure = entry.mainAgent?.state === 'done' ? entry.mainAgent.failure : undefined
  const stop =
    failure?.held === true && failure.usageLimit
      ? usageLimitStopOf({ usageLimitStop: { resetsAt: failure.usageLimit.resetsAt ?? null } }, now)
      : null
  return stop && entry.worktreeId
    ? {
        ...stop,
        sessionId: entry.paneKey,
        workspaceId: entry.worktreeId,
        name: null,
        agent: 'claude'
      }
    : null
}

/** Every stopped session the host lists, with its workspace, soonest first. */
export function usageLimitStops(
  sessions: AgentSessionStatusSnapshot,
  now: number
): (NamedUsageLimitStop & { workspaceId: string })[] {
  const stops: (NamedUsageLimitStop & { workspaceId: string })[] = []
  for (const summary of sessions.values()) {
    const stop = usageLimitStopOf(summary, now)
    if (stop) {
      stops.push({
        ...stop,
        sessionId: summary.sessionId,
        workspaceId: summary.workspaceId,
        name: summary.conversationName ?? null,
        agent: summary.agent
      })
    }
  }
  return stops.sort(
    (a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.sessionId.localeCompare(b.sessionId)
  )
}

/** "Continues at 9:50 PM", or "Hit limit · resets 9:50 PM" when Murcott won't continue it. */
export function usageLimitStopText(t: Translate, stop: UsageLimitStop): string {
  if (stop.at === null) {
    return t('bots.usageLimit.reachedTitle', 'Usage limit reached')
  }
  const time = formatUsageLimitResetClock(stop.at)
  return stop.auto
    ? t('bots.usageLimit.continuesAt', 'Continues at {{time}}', { time })
    : t('bots.usageLimit.hitLimit', 'Hit limit · resets {{time}}', { time })
}

/** A chat, worker or run stopped on its usage limit, said while nothing of the bot's works or
 *  waits on the owner; those still speak first. */
export type BotRowLimit = { place: string | null; stop: NamedUsageLimitStop }

/** Lines about live work or the owner, which a stop never covers; a past activity or a wait can be. */
const LIVE_LINES: ReadonlySet<BotRowLine['kind']> = new Set([
  'paused',
  'reading',
  'replying',
  'needYouElsewhere',
  'workingElsewhere'
])

/** The row's stop in place of its line, named by where it stopped; none while the bot is busy. */
export function botRowLimit(
  stop: NamedUsageLimitStop | null | undefined,
  line: BotRowLine | null,
  busy: boolean,
  chatSessionId: string | null | undefined,
  t: Translate
): BotRowLimit | null {
  if (!stop || busy || (line && LIVE_LINES.has(line.kind))) {
    return null
  }
  return {
    place: stop.sessionId === chatSessionId ? t('bots.chats.home', 'Home Chat') : stop.name,
    stop
  }
}
