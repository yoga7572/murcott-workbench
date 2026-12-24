// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import en from '@/i18n/locales/en.json'
import zhHant from '@/i18n/locales/zh-Hant.json'
import zh from '@/i18n/locales/zh.json'
import type { AgentSessionSeatStop } from '../../../../../../shared/agent-session/lifecycle/stopping/agent-session-seat-stop'
import { structuredAgentSessionStatusBlock } from '../../../../../../shared/agent-session/view/structured-agent-session-status-block'
import { NativeChatMurcottStopContext } from './native-chat-murcott-stop-context'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

const takeAgain = vi.fn<(itemId: string) => Promise<boolean>>()
const view = {
  hostLabel: null,
  remoteHost: false,
  continueAvailable: false,
  offeredTurnItemId: null,
  continueNow: () => {},
  usageLimitTurnItemId: null,
  takeAgain
}
const show = (seatStop: AgentSessionSeatStop): void => {
  cleanup()
  const block = structuredAgentSessionStatusBlock(
    { kind: 'status', text: 'fallback', tone: 'error', seatStop },
    undefined,
    'row-1'
  )
  render(
    <NativeChatMurcottStopContext.Provider value={view}>
      <NativeChatNoticeRow block={block} messageId="row-1" />
    </NativeChatMurcottStopContext.Provider>,
    { wrapper: TooltipProvider }
  )
}
const button = (): HTMLElement | null => screen.queryByRole('button')

afterEach(() => {
  cleanup()
  takeAgain.mockReset()
})

it('says each kind in its own words, with what the CLI said', () => {
  show({ kind: 'usage', reason: "You've hit your 5-hour limit", resetsAt: Date.now() + 60_000 })
  expect(document.body.textContent).toMatch(
    /Usage limit reached.*Resets .*The CLI said: You've hit/
  )
  show({ kind: 'usage' })
  expect(document.body.textContent).not.toMatch(/Resets/)
  show({ kind: 'timeout' })
  expect(document.body.textContent).toMatch(/took too long.*gave no reason/)
  show({ kind: 'error' })
  expect(document.body.textContent).toMatch(/An error ended this turn/)
  show({ kind: 'something-newer' })
  expect(document.body.textContent).toMatch(/This turn was not finished/)
})

it('says what the button does in every language, and promises to send nothing', () => {
  const tips = [en, zh, zhHant].map(
    (words) => words.components['native-chat'].seatStop.takeAgainTip
  )
  expect(tips).toEqual([
    'Lets this seat take messages again. It does not send anything for you.',
    '让这个席位可以再收话；不会替你发送任何话。',
    '讓這個席位可以再收話；不會替你送任何話。'
  ])
})

it('says why the old terminal tab was left open', () => {
  show({ kind: 'error', oldTabKept: true })
  expect(document.body.textContent).toMatch(/still running in the old terminal tab/)
  show({ kind: 'error' })
  expect(document.body.textContent).not.toMatch(/old terminal tab/)
})

it('offers the button only while the seat waits, and says when it did not work', async () => {
  show({ kind: 'usage' })
  expect(button()).toBeNull()
  show({ kind: 'usage', held: true })
  takeAgain.mockResolvedValue(false)
  fireEvent.click(button()!)
  expect(takeAgain.mock.calls).toEqual([['row-1']])
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/did not work/))
  expect(button()).toHaveProperty('disabled', false)
})
