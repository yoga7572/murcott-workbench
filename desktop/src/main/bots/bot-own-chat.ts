// A bot's own chat, as its chat list counts one; never a worker a Dispatch started in its home.
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  isMurcottSessionId,
  type MurcottSessionId
} from '../../shared/agent-session/identity/murcott-session-address'
import { resolveMurcottSessionParty } from '../runtime/orchestration/addressing/orchestration-party'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { SessionPartyReader } from '../runtime/orchestration/addressing/session-party-reader'
import { botChatRecordRow } from '../runtime/rpc/methods/bots-chats'

/** Orchestration's own answer: a structured worker's party carries its handle; a lost one throws. */
function isStructuredWorkerSession(
  sessionId: MurcottSessionId,
  db: SessionPartyReader,
  store: AgentSessionRecordReader
): boolean {
  try {
    return resolveMurcottSessionParty(sessionId, db, store).terminalHandle !== null
  } catch {
    return true
  }
}

export function isBotOwnChat(
  record: AgentSessionConversationView,
  db: SessionPartyReader,
  store: AgentSessionRecordReader
): boolean {
  // Whether the list shows a record does not depend on which root it is listed under.
  return (
    isMurcottSessionId(record.sessionId) &&
    botChatRecordRow(record, (id) => id, new Map()) !== null &&
    !isStructuredWorkerSession(record.sessionId, db, store)
  )
}
