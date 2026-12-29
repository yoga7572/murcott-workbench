import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import type { BotRowLine } from '../../../../shared/bots/bot-row-line'

// The terminal has its own pane key. Only the exact Home session may supply a
// preview. Don't fall back to the agent's most recent prompt, a command, or a
// similarly named participant in another conversation.
export type HomeLine = { text: string; at: number; waiting: boolean }

function summaryLine(summary: AgentSessionStatusSummary): HomeLine | null {
  const waiting = summary.status === 'attention'
  const text = waiting
    ? summary.awaitsBlockingQuestion?.text
    : summary.status === 'idle' &&
        !summary.usageLimitStop &&
        (!summary.turnOutcome || summary.turnOutcome === 'success')
      ? summary.lastAssistantMessage
      : undefined
  const label = waiting ? text : text?.trimStart().replace(/^#{1,6}[ \t]+/, '')
  const preview = label
    ?.trim()
    .replace(/\s+/g, ' ')
    .slice(0, 240)
    .replace(/[\uD800-\uDBFF]$/u, '')
  return preview && Number.isFinite(summary.updatedAt)
    ? { text: preview, at: summary.updatedAt, waiting }
    : null
}

export function homeLines(previous: ReadonlyMap<string, HomeLine>, event: AgentSessionStatusEvent) {
  if (event.type === 'end') {
    return new Map<string, HomeLine>()
  }
  if (event.type === 'snapshot' && event.namingActiveSessionIds !== undefined) {
    return previous
  }
  const result = event.type === 'snapshot' ? new Map<string, HomeLine>() : new Map(previous)
  if (event.type === 'removed') {
    for (const id of event.sessionIds) {
      result.delete(id)
    }
  } else {
    for (const row of event.type === 'snapshot' ? event.sessions : [event.session]) {
      if (isBotGroupMemberSession(row.sessionId)) {
        continue
      }
      const before = previous.get(row.sessionId)
      const next = summaryLine(row)
      if (!next) {
        result.delete(row.sessionId)
      } else if (
        before &&
        before.text === next.text &&
        before.at === next.at &&
        before.waiting === next.waiting
      ) {
        result.set(row.sessionId, before)
      } else {
        result.set(row.sessionId, next)
      }
    }
  }
  return result.size === previous.size &&
    Array.from(result).every(([id, line]) => previous.get(id) === line)
    ? previous
    : result
}

export function homeRowLine(
  preview: HomeLine | null,
  fallback: BotRowLine | null,
  busy: boolean,
  terminalHeader = false
): BotRowLine | null {
  if (!preview || fallback?.kind === 'paused' || fallback?.kind === 'permissionNeeded') {
    return fallback
  }
  if (
    !preview.waiting &&
    (terminalHeader ||
      busy ||
      fallback?.kind === 'needYouElsewhere' ||
      (fallback?.kind === 'activity' && fallback.at !== null && fallback.at > preview.at))
  ) {
    return fallback
  }
  return { kind: 'activity', place: null, text: preview.text, at: preview.at }
}
