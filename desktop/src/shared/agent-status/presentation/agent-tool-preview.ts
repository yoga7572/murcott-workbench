import { CODEX_ASYNC_QUESTION_TOOL } from '../../native-chat/input/questions/codex-async-question-input'
import { isAskUserQuestionTool } from '../lifecycle/agent-question-answered-intent'
import { murcottCliDisplayToolInput } from '../../cli/murcott-cli-display-command'

// Share the `tool: input` line across agent rows, child rows and activity threads.

type AgentToolPreviewFields = { toolName?: string | null; toolInput?: string | null }

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Only OSC 7501 programs may show bare input as their message; an agent’s orphaned tool argument needs a tool name. */
export function agentToolPreviewInput(
  entry: AgentToolPreviewFields,
  allowsBareInput: boolean
): string {
  const toolName = trimmedString(entry.toolName)
  const rawInput = trimmedString(entry.toolInput)
  if (!rawInput || (!toolName && !allowsBareInput)) {
    return ''
  }
  return murcottCliDisplayToolInput(toolName || undefined, rawInput)
}

/** A question tool's id would push the question out of a narrow row. */
export function agentToolDisplayName(toolName: string | null | undefined): string {
  const name = trimmedString(toolName)
  return name === CODEX_ASYNC_QUESTION_TOOL || isAskUserQuestionTool(name) ? 'question' : name
}

export function formatAgentToolPreviewLine(
  entry: AgentToolPreviewFields,
  allowsBareInput: boolean
): string {
  const toolName = agentToolDisplayName(entry.toolName)
  const toolInput = agentToolPreviewInput(entry, allowsBareInput)
  // The person is asked this, so the row says it in its own words and not as a tool's argument.
  if (
    toolInput &&
    !toolInput.startsWith('{') &&
    isAskUserQuestionTool(entry.toolName ?? undefined)
  ) {
    return toolInput
  }
  if (toolName && toolInput) {
    return `${toolName}: ${toolInput}`
  }
  return toolName || toolInput
}
