// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { i18n } from '@/i18n/i18n'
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
const showInChat = (more: { presentation?: string } | { text: string } = {}): void => {
  cleanup()
  const body = AgentJournalItemBodySchema.parse({
    kind: 'status',
    // Mode receipts have neither a presentation nor a terminal tab. Both affect notice routing.
    ...('text' in more
      ? more
      : { text: 'In the words of the host', terminalTabId: 'seat-1', ...more })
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

it.each([
  [
    'en',
    'Permissions changed to “Accept edits”. Claude Code restarted to continue this conversation.'
  ],
  ['zh', '权限模式已改为「接受编辑」。Claude Code 已重启，以接续本次对话。'],
  ['zh-Hant', '許可模式已改為「接受編輯」。Claude Code 已重新啟動，以接續這段對話。']
])('renders a saved permission restart note in %s', async (language, words) => {
  if (language !== 'en') {
    const catalog = readFileSync(`src/renderer/src/i18n/locales/${language}.json`, 'utf8')
    i18n.addResourceBundle(language, 'translation', JSON.parse(catalog))
  }
  try {
    await i18n.changeLanguage(language)
    showInChat({ text: '許可模式改成 Accept edits，Claude Code 已用新模式接續重開。' })
    expect(button()).toBeNull()
    expect(document.body.textContent).toContain(words)
    expect(calls).toEqual([])
  } finally {
    cleanup()
    await i18n.changeLanguage('en')
  }
})

it('distinguishes a fresh restart and preserves unrecognized host text', () => {
  for (const [recorded, shown] of [
    ['Ask for approval', 'Ask for approval'],
    ['Approve for me', 'Approve for me'],
    ['Full access', 'Full access'],
    ['你自己的設定', 'Claude Code settings']
  ]) {
    showInChat({ text: `許可模式改成 ${recorded}，Claude Code 已用新模式重開。` })
    expect(document.body.textContent).toContain(
      `Permissions changed to “${shown}”. Claude Code restarted.`
    )
    expect(document.body.textContent).not.toContain('continue this conversation')
  }
  for (const original of [
    '許可模式改成 Unknown，Claude Code 已用新模式重開。',
    '許可模式改成 Ask for approval，Claude Code 已用新模式接續重開。附註'
  ]) {
    showInChat({ text: original })
    expect(document.body.textContent).toContain(original)
  }
})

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
