// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type { AgentJournalApprovalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { NativeChatResolutionReceipt } from './NativeChatResolutionReceipt'

const reveal = vi.hoisted(() => vi.fn())
vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({ revealTerminalPane: reveal }))

const tabId = toWebTerminalSurfaceTabId('seat-1')
const answered = (more: Partial<AgentJournalApprovalItem>): AgentJournalApprovalItem => ({
  kind: 'approval',
  title: 'Allow Bash?',
  toolName: 'Bash',
  detail: 'touch a',
  options: [{ id: 'terminal', label: '改到終端回答' }],
  resolution: { state: 'resolved', resolvedBy: null, selectedOptionId: 'terminal', resolvedAt: 1 },
  ...more
})
const show = (more: Partial<AgentJournalApprovalItem>): void => {
  cleanup()
  render(<NativeChatResolutionReceipt body={answered(more)} />, { wrapper: TooltipProvider })
}
const button = (): HTMLElement | null => screen.queryByRole('button', { name: 'Show terminal' })

beforeEach(() => {
  reveal.mockClear()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these members of a tab and a layout.
  useAppStore.setState({
    tabsByWorktree: { 'folder:ada': [{ id: tabId, worktreeId: 'folder:ada' }] },
    terminalLayoutsByTabId: { [tabId]: { activeLeafId: 'leaf-1' } }
  } as never)
})
afterEach(cleanup)

it('leads from a prompt moved to the terminal to the tab it is answered in', () => {
  show({ terminalTabId: 'seat-1' })
  expect(reveal).not.toHaveBeenCalled()
  fireEvent.click(button()!)
  expect(reveal.mock.calls).toEqual([
    [{ worktreeId: 'folder:ada', tabId, leafId: 'leaf-1', executionHostId: null }]
  ])
})

it('offers nothing for a tab that is closed, or a prompt answered on its card', () => {
  show({ terminalTabId: 'gone' })
  expect(button()).toBeNull()
  show({})
  expect(button()).toBeNull()
})
