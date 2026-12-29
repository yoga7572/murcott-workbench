// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { invalidateHomeReport } from '@/lib/local-home-report'
import { LocalHomeTerminal } from './LocalHomeTerminal'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: read }))
vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({ revealTerminalPane: vi.fn() }))
vi.mock('./bot-presentation', () => ({ botErrorMessage: vi.fn() }))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only identity and launch are displayed.
const bot = { id: 'east', name: 'Maple', chatSessionId: 'home', launch: { model: 'opus' } } as Bot
const row = (model: string) => ({
  botId: bot.id,
  sessionId: bot.chatSessionId,
  state: 'ready',
  model,
  target: { tabId: 'tab', leafId: 'leaf', worktreeId: 'dock' }
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  vi.useRealTimers()
})

it('refreshes the terminal report with the Home options without waiting for a timer', async () => {
  vi.useFakeTimers()
  read.mockResolvedValueOnce(row('amber')).mockResolvedValueOnce(row('ocean'))
  const view = render(<LocalHomeTerminal bot={bot} />)
  await act(async () => {})
  await act(async () => invalidateHomeReport('other'))
  expect(view.container.textContent).toContain('amber')
  view.rerender(<LocalHomeTerminal bot={bot} />)
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => invalidateHomeReport('home'))
  expect(read).toHaveBeenCalledTimes(2)
  expect(view.container.textContent).toContain('ocean')
  expect(view.container.querySelector('button')?.title).toContain('opus')
})

it('ignores an older seat read even if it arrives after the new model', async () => {
  vi.useFakeTimers()
  const first = Promise.withResolvers<ReturnType<typeof row>>()
  read.mockReturnValueOnce(first.promise).mockResolvedValueOnce(row('ocean'))
  const view = render(<LocalHomeTerminal bot={bot} />)
  await act(async () => invalidateHomeReport('home'))
  await act(async () => first.resolve(row('amber')))
  expect(view.container.textContent).toContain('ocean')
  expect(read).toHaveBeenCalledTimes(2)
})
