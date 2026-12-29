// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { activateWebRuntimeSessionTab } from '@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle'
import { useTabGroupActivationCommands } from './useTabGroupActivationCommands'

vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({}) } }))
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    focusGroup: vi.fn(),
    activateTab: vi.fn(),
    setActiveTab: vi.fn(),
    setActiveTabType: vi.fn()
  }
}))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  runtimeEnvironmentIdOrLocalUnlessTwin: () => 'murcott-local'
}))
vi.mock('@/runtime/web-session-tabs-sync/actions/web-runtime-session-tab-lifecycle', () => ({
  activateWebRuntimeSessionTab: vi.fn()
}))
vi.mock('../../terminal-pane/input/focus/focus-terminal-tab-surface', () => ({
  focusTerminalTabSurface: vi.fn()
}))
vi.mock('@/lib/agent-session/structured-agent-session-tab-activation', () => ({
  activateStructuredAgentSessionTab: vi.fn()
}))

afterEach(cleanup)

it('binds a delayed terminal activation to its local tab so it cannot reselect over Home', () => {
  const worktreeId = 'folder:sable'
  const groupId = 'one'
  const tab: Tab = {
    worktreeId,
    groupId,
    id: 'local-terminal-tab',
    entityId: 'terminal-handle',
    contentType: 'terminal',
    label: 'Sable',
    customLabel: null,
    color: null,
    createdAt: 0,
    sortOrder: 0
  }
  const { result } = renderHook(() =>
    useTabGroupActivationCommands({
      worktreeId,
      groupId,
      groupTabs: [tab],
      worktreeState: {
        groups: [],
        groupTabs: [tab],
        terminalTabs: [],
        browserTabs: [],
        expandedPaneByTabId: {},
        terminalLayoutsByTabId: {},
        generatedTabTitlesEnabled: false,
        mobileEmulatorEnabled: false
      }
    })
  )
  result.current.activateTerminal(tab.entityId)
  expect(activateWebRuntimeSessionTab).toHaveBeenCalledWith(
    expect.objectContaining({
      worktreeId,
      tabId: tab.entityId,
      environmentId: 'murcott-local',
      expectedCurrentLocalTabId: tab.id
    })
  )
})
