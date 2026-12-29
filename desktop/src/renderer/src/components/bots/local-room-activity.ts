import type {
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../../../shared/agent-session/agent-session-wire'
import { isBotGroupMemberSession, type BotGroup } from '../../../../shared/bots/bot-group'

export type RoomActivity = {
  roomId: string
  botId: string
  sessionId: string
  state: 'waiting' | 'working' | 'check'
}

export type ActiveSessions = ReadonlyMap<string, RoomActivity['state']>

function activity(summary: AgentSessionStatusSummary): RoomActivity['state'] | null {
  if (summary.status === 'attention' || summary.awaitsAnswer) {
    return 'waiting'
  }
  if (summary.status === 'working') {
    return 'working'
  }
  return summary.turnOutcome === 'failure' || summary.usageLimitStop ? 'check' : null
}

// Only keep the states of live group chats. Never retain prompt text, copies of
// Home conversations or old observations once the connection drops.
export function updateRoomSessions(
  previous: ActiveSessions | null,
  event: AgentSessionStatusEvent
): ActiveSessions | null {
  if (event.type === 'end') {
    return null
  }
  if (event.type === 'snapshot' && event.namingActiveSessionIds !== undefined) {
    return previous
  }
  const next =
    event.type === 'snapshot' ? new Map<string, RoomActivity['state']>() : new Map(previous)
  if (event.type === 'removed') {
    for (const id of event.sessionIds) {
      next.delete(id)
    }
  } else {
    for (const item of event.type === 'snapshot' ? event.sessions : [event.session]) {
      if (!isBotGroupMemberSession(item.sessionId)) {
        continue
      }
      const mark = activity(item)
      if (mark) {
        next.set(item.sessionId, mark)
      } else {
        next.delete(item.sessionId)
      }
    }
  }
  if (
    previous &&
    next.size === previous.size &&
    Array.from(next).every(([id, mark]) => previous.get(id) === mark)
  ) {
    return previous
  }
  return next
}

// A member can work in several discussions. Keep the discussion and session id
// from that roster together even when every discussion has the same names.
export function roomActivity(
  group: Pick<BotGroup, 'id' | 'members' | 'threads'>,
  sessions: ActiveSessions | null
): RoomActivity[] {
  const result: RoomActivity[] = []
  if (!sessions?.size) {
    return result
  }
  const seen = new Set<string>()
  for (const room of [group, ...(group.threads ?? [])]) {
    for (const { botId, sessionId } of room.members) {
      const state = sessions.get(sessionId)
      if (state && !seen.has(sessionId)) {
        seen.add(sessionId)
        result.push({ botId, sessionId, roomId: room.id, state })
      }
    }
  }
  const rank = { waiting: 0, check: 1, working: 2 }
  return result.sort((a, b) => rank[a.state] - rank[b.state])
}
