import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionAttachment } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'

/** What a message of this chat said, for sending the same once more; null when its row is not loaded. */
export function structuredAgentSessionSentMessage(
  items: readonly AgentJournalRenderItem[],
  clientMessageId: string
): { text: string; attachments: StructuredAgentSessionAttachment[] } | null {
  const key = agentJournalSubmissionKey(clientMessageId)
  const body = items.find((item) => item.itemId === key)?.body
  if (body?.kind !== 'message' || body.role !== 'user') {
    return null
  }
  return {
    text: body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n'),
    attachments: body.blocks.flatMap((block) =>
      block.type === 'image-ref' && block.path !== undefined
        ? [{ path: block.path, previewUri: block.path }]
        : []
    )
  }
}
