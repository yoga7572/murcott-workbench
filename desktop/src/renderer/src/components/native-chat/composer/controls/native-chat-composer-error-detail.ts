import type { StructuredAgentSessionCommandRefusalCause } from '../../../../../../shared/agent-session/view/structured-agent-session-composer'

export type NativeChatComposerErrorDetail = {
  /** Route a command back to its terminal without implying an execution failure. */
  terminalHint?: boolean
  /** Error text Murcott did not write, shown apart and copyable. */
  errorText?: string
  /** A refused send or command's cause: its line is said only while that still holds. */
  refusedWhile?: StructuredAgentSessionCommandRefusalCause | 'mentionHold'
}
