import { useAppStore } from '@/store'
import { isAgentTurnUnacknowledged } from '@/attention/agent-attention-acknowledgement'
import { agentAttentionTurnAt } from '../../../../../shared/agent-status/presentation/agent-turn-unread'
import { recognizeAgentProcess } from '../../../../../shared/agent-status/process/agent-process-recognition'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'
import type { PtyRunningWorkProbe } from '../../../../../shared/terminal/pty/lifecycle/pty-running-work-probe'

/**
 * Closing asks only for an agent that works, waits for the person, or finished something they have not
 * seen. Any other program closes with its terminal. What cannot be told is asked about.
 */
export function closeAsksAbout(tabId: string, probe: PtyRunningWorkProbe): boolean {
  if (probe.verdict !== 'live') {
    return false
  }
  const state = useAppStore.getState()
  const leaves = state.terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId ?? {}
  const leafId = Object.keys(leaves).find((leaf) => leaves[leaf] === probe.ptyId)
  const paneKey =
    leafId && isTerminalLeafId(leafId) && !tabId.includes(':') ? makePaneKey(tabId, leafId) : null
  const entry = paneKey ? state.agentStatusByPaneKey.get(paneKey) : undefined
  if (!paneKey || !entry) {
    // One typed into a shell has no row that says what it is doing.
    return !probe.foregroundProcess || recognizeAgentProcess(probe.foregroundProcess) !== null
  }
  if (entry.state !== 'done' || (entry.subagents?.length ?? 0) > 0) {
    return true
  }
  return (
    entry.sessionBoundary !== true &&
    isAgentTurnUnacknowledged(
      state.acknowledgedAgentsByPaneKey[paneKey] ?? 0,
      agentAttentionTurnAt(entry)
    )
  )
}
