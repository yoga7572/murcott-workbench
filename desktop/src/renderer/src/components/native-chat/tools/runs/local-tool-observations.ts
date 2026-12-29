import { isThisComputerEnvironment } from '@/lib/files/os-open/this-computer-host'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { isUnverifiedEndAgentJournalToolCall } from '../../../../../../shared/agent-session/journal/agent-journal-tool-call-lifecycle'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatToolRunOutcome } from '../../../../../../shared/native-chat/tools/native-chat-tool-run-outcome'

// PreToolUse can precede the permission card. Only the card knows what the person chose.
export function localToolObservations(
  blocks: NativeChatBlock[],
  target?: RuntimeFileOperationArgs['target']
): { unconfirmed: ReadonlySet<NativeChatBlock>; failedCallCount: number } | null {
  if (target?.kind !== 'environment' || !isThisComputerEnvironment(target.environmentId)) {
    return null
  }
  const unconfirmed = new Set<NativeChatBlock>()
  const reported = new Set<string>()
  for (const block of blocks) {
    if (block.type === 'tool-result' && block.callId) {
      reported.add(block.callId)
    }
  }
  for (const block of blocks) {
    if (
      block.type === 'tool-call' &&
      !(block.callId && reported.has(block.callId)) &&
      (block.state === 'running' || isUnverifiedEndAgentJournalToolCall(block))
    ) {
      unconfirmed.add(block)
    }
  }
  if (unconfirmed.size === 0) {
    return null
  }
  const observed = blocks.filter((block) => !unconfirmed.has(block))
  return { unconfirmed, failedCallCount: nativeChatToolRunOutcome(observed, {}).failedCallCount }
}
