import {
  agentMainAgentVerdict,
  agentVerdictDisplayMark,
  type AgentMainAgentVerdictSource
} from '../lifecycle/agent-main-agent-verdict'
import type { AgentStatusEntry } from '../contracts/agent-status-types'
import { isProgramStatusRow } from '../../program-status/program-status-row'

type VerdictLineSource = AgentMainAgentVerdictSource &
  Partial<
    Pick<AgentStatusEntry, 'lastAssistantMessage' | 'agentType' | 'programStatus' | 'observation'>
  >

/** The words for a turn that was cut short; without them they read in English, as mobile shows them. */
export type AgentVerdictLineLabels = { failed?: string; limited?: string }

/** Replace previews with the verdict: user Stop, interruption by a newer request, or crash failure. */
export function agentVerdictStatusLine(
  entry: VerdictLineSource,
  labels: AgentVerdictLineLabels = {}
): string | null {
  switch (agentVerdictDisplayMark(entry)) {
    case 'failed':
      return failedLine(entry, labels.failed ?? 'Failed')
    case 'limited':
      return labels.limited ?? 'Usage limit reached'
    case 'interrupted':
      return agentMainAgentVerdict(entry) === 'cancellation' ? 'Interrupted by user' : 'Interrupted'
    case 'unconfirmed':
      return 'Couldn’t confirm'
    case null:
      return null
  }
}

// Only program errors are reliable one-line failure summaries; agent replies may be unrelated prose.
function failedLine(entry: VerdictLineSource, failed: string): string {
  if (!isProgramStatusRow(entry)) {
    return failed
  }
  const message = entry.lastAssistantMessage?.trim() || entry.programStatus?.message
  return message ? `${failed}: ${message}` : failed
}
