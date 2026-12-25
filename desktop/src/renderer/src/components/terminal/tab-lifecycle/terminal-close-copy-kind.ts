import { useAppStore } from '@/store'
import type { CloseTerminalDialogCopyKind } from '../../terminal-pane/layout/close/CloseTerminalDialog'
import { recognizeAgentProcess } from '../../../../../shared/agent-status/process/agent-process-recognition'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import {
  isTerminalLeafId,
  makePaneKey
} from '../../../../../shared/workspace-layout/stable-pane-id'

/** Share agent classification across pane- and PTY-scoped close prompts so identical closes use identical copy. */
export function resolveLeafCloseCopyKind(
  tabId: string,
  leafId: string | null | undefined,
  foregroundProcess?: string | null
): CloseTerminalDialogCopyKind {
  return resolveLeafAgentType(tabId, leafId) || recognizeAgentProcess(foregroundProcess)
    ? 'agent'
    : 'command'
}

function resolveLeafAgentType(tabId: string, leafId: string | null | undefined): AgentType | null {
  // Legacy/mid-attach leaf IDs may fail makePaneKey; confirmation must not break close.
  if (!leafId || !isTerminalLeafId(leafId) || !tabId || tabId.includes(':')) {
    return null
  }
  const agentStatusByPaneKey = useAppStore.getState().agentStatusByPaneKey
  const agentType = agentStatusByPaneKey.get(makePaneKey(tabId, leafId))?.agentType
  return agentType && agentType !== 'unknown' ? agentType : null
}

/** Agent copy wins mixed splits because stopping an agent mid-task is the costlier surprise; only a lone busy agent is named. */
export function resolveBusyPtyCloseSubject(
  tabId: string,
  busyPtyIds: readonly string[],
  /** What runs in front, by pty. A CLI typed into a shell has no status row; its program name says what it is. */
  foregroundProcesses: ReadonlyMap<string, string> = new Map()
): { copyKind: CloseTerminalDialogCopyKind; agent?: AgentType } {
  const ptyIdsByLeafId =
    useAppStore.getState().terminalLayoutsByTabId?.[tabId]?.ptyIdsByLeafId ?? {}
  const agents = new Set<AgentType>()
  for (const [leafId, ptyId] of Object.entries(ptyIdsByLeafId)) {
    const agent = busyPtyIds.includes(ptyId)
      ? (resolveLeafAgentType(tabId, leafId) ??
        recognizeAgentProcess(foregroundProcesses.get(ptyId))?.agent)
      : null
    if (agent) {
      agents.add(agent)
    }
  }
  if (agents.size === 0) {
    return { copyKind: 'command' }
  }
  return agents.size === 1 ? { copyKind: 'agent', agent: [...agents][0] } : { copyKind: 'agent' }
}
