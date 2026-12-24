// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import { AgentJournalItemBodySchema } from '../../../../../../shared/agent-session/journal/agent-session-journal-schemas'
import type {
  AgentJournalRenderItem,
  AgentJournalStatusItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredAgentSessionMessages } from '../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { structuredAgentSessionStatusBlock } from '../../../../../../shared/agent-session/view/structured-agent-session-status-block'
import { toWebTerminalSurfaceTabId } from '../../../../../../shared/workspace-layout/terminal-surface-id'
import { MessageRow } from '../rows/NativeChatMessageRow'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const reveal = vi.hoisted(() => vi.fn())
vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({ revealTerminalPane: reveal }))

const tabId = toWebTerminalSurfaceTabId('seat-1')
const calls: unknown[] = []
const show = (terminalTabId?: string): void => {
  cleanup()
  const sent = {
    kind: 'status',
    text: 'The CLI waits for you',
    ...(terminalTabId ? { terminalTabId } : {})
  }
  const body = AgentJournalItemBodySchema.parse(sent) as AgentJournalStatusItem
  render(<NativeChatNoticeRow block={structuredAgentSessionStatusBlock(body)} messageId="row" />, {
    wrapper: TooltipProvider
  })
}
/** The same line as the chat draws it: from the journal's item, through the transcript's own row. */
const showInChat = (more: { presentation?: string } = {}): void => {
  cleanup()
  const body = AgentJournalItemBodySchema.parse({
    kind: 'status',
    text: 'In the words of the host',
    terminalTabId: 'seat-1',
    ...more
  }) as AgentJournalStatusItem
  const item: AgentJournalRenderItem = {
    itemId: 'row',
    sequence: 1,
    revision: 1,
    observedAt: 1,
    turnScope: { kind: 'thread' },
    body
  }
  const [message] = projectStructuredAgentSessionMessages([item], [], [])
  render(<MessageRow message={message!} expandSignal={false} onScrollMessageToTop={() => {}} />, {
    wrapper: TooltipProvider
  })
}
const button = (): HTMLElement | null => screen.queryByRole('button', { name: 'Go to terminal' })

beforeEach(() => {
  reveal.mockClear()
  calls.length = 0
  const call = async (request: unknown): Promise<unknown> => calls.push(request)
  Object.assign(window, { api: { runtime: { call }, pty: { write: call } } })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these members of a tab and a layout.
  useAppStore.setState({
    tabsByWorktree: { 'folder:ada': [{ id: tabId, worktreeId: 'folder:ada' }] },
    terminalLayoutsByTabId: { [tabId]: { activeLeafId: 'leaf-1' } }
  } as never)
})
afterEach(cleanup)

it('leads from the line that says the CLI waits in its terminal to that tab, and sends nothing', () => {
  show('seat-1')
  expect(document.body.textContent).toContain('The CLI waits for you')
  expect(reveal).not.toHaveBeenCalled()
  fireEvent.click(button()!)
  expect(reveal.mock.calls).toEqual([
    [{ worktreeId: 'folder:ada', tabId, leafId: 'leaf-1', executionHostId: null }]
  ])
  expect(calls).toEqual([])
})

it('has that button in the chat itself, not only as a row of its own', () => {
  showInChat()
  expect(document.body.textContent).toContain('In the words of the host')
  fireEvent.click(button()!)
  expect(reveal).toHaveBeenCalledTimes(1)
})

it('says in the words of the page that a CLI started again has not reported, and leads to its tab', () => {
  showInChat({ presentation: 'cli-start-unreported' })
  expect(document.body.textContent).toMatch(
    /started again a while ago and has not said that it is ready/
  )
  expect(document.body.textContent).not.toContain('In the words of the host')
  fireEvent.click(button()!)
  expect(reveal).toHaveBeenCalledTimes(1)
  expect(calls).toEqual([])
})

it('offers nothing for a tab that is closed, or on any other line', () => {
  show('gone')
  expect(button()).toBeNull()
  show()
  expect(button()).toBeNull()
})
