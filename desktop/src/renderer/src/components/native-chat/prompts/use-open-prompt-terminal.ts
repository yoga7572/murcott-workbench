import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { toHostSessionTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'

function findTerminalTab(state: AppState, hostTabId: string) {
  for (const tabs of Object.values(state.tabsByWorktree)) {
    const tab = tabs.find((candidate) => toHostSessionTabId(candidate.id) === hostTabId)
    if (tab) {
      return tab
    }
  }
  return undefined
}

/** Shows the terminal tab a prompt was moved to; undefined once that tab is closed. It only switches tabs. */
export function useOpenPromptTerminal(hostTabId: string | undefined): (() => void) | undefined {
  const isOpen = useAppStore(
    (state) => hostTabId !== undefined && findTerminalTab(state, hostTabId) !== undefined
  )
  if (!isOpen || hostTabId === undefined) {
    return undefined
  }
  return () => {
    const state = useAppStore.getState()
    const tab = findTerminalTab(state, hostTabId)
    if (tab) {
      const leafId = state.terminalLayoutsByTabId[tab.id]?.activeLeafId ?? null
      revealTerminalPane({
        worktreeId: tab.worktreeId,
        tabId: tab.id,
        leafId,
        executionHostId: null
      })
    }
  }
}
