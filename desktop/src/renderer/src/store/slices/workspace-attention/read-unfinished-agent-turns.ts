import { isAgentSubjectUnread } from '@/attention/agent-attention-acknowledgement'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { omitRecordKeys } from '../worktrees/teardown/record-key-omission'
import { settleAttentionRemovedBy } from './attention-removal-follow-up'
import { workspaceAgentPaneKeys } from './workspace-agent-pane-index'
import type {
  WorkspaceAttentionGet,
  WorkspaceAttentionSet,
  WorkspaceAttentionSlice
} from './workspace-attention-contract'
import { paneKeyTabId } from './workspace-live-markers'
import { settleWorkspaceUnreadFlag } from './workspace-unread-flag'
import { flaggedRow } from './workspace-unread-flag-reads'

export function readUnfinishedAgentTurns(
  set: WorkspaceAttentionSet,
  get: WorkspaceAttentionGet,
  panes: Parameters<WorkspaceAttentionSlice['readUnfinishedAgentTurns']>[0]
): void {
  for (const { paneKey, workspaceId } of panes) {
    settleAttentionRemovedBy(set, get, () => {
      get().acknowledgeAgents([paneKey], undefined, 'explicit')
      const tabId = paneKeyTabId(paneKey)
      // The tab's marker names no pane, so with more than one pane in the tab it may be another's.
      if (tabId && collectLeafIds(get().terminalLayoutsByTabId[tabId]?.root).length <= 1) {
        set((s) =>
          s.unreadTerminalTabs[tabId]
            ? { unreadTerminalTabs: omitRecordKeys(s.unreadTerminalTabs, new Set([tabId])) }
            : s
        )
      }
    })
    // After a restart nobody knows which marker raised the flag. With no other agent's news in the
    // workspace, and no mark of the user's, it was this one's.
    const state = get()
    const { isUnread, hostId } = flaggedRow(state, workspaceId)
    if (
      !hostId ||
      !isUnread ||
      state.workspacesMarkedUnreadByUser[composeWorktreeHostIdentity(hostId, workspaceId)] ||
      workspaceAgentPaneKeys(state, workspaceId).some((key) =>
        isAgentSubjectUnread(
          {
            liveTurns: state.agentStatusByPaneKey,
            acknowledgedTurnStartedAt: state.acknowledgedAgentsByPaneKey
          },
          key
        )
      )
    ) {
      continue
    }
    settleWorkspaceUnreadFlag(set, get, workspaceId, 'arrival', hostId)
  }
}
