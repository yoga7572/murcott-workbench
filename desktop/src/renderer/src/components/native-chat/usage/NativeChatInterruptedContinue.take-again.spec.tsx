// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { structuredAgentSessionStatusBlock } from '../../../../../shared/agent-session/view/structured-agent-session-status-block'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { NativeChatMurcottStopContext } from '../messages/notices/native-chat-murcott-stop-context'
import { NativeChatNoticeRow } from '../messages/notices/NativeChatNoticeRow'
import { useNativeChatInterruptedContinuation } from './NativeChatInterruptedContinue'

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: vi.fn()
}))
const call = vi.mocked(callStructuredAgentSession)
const target = { kind: 'local' } as const
const send = vi.fn()
const block = structuredAgentSessionStatusBlock(
  { kind: 'status', text: 'fallback', tone: 'error', seatStop: { kind: 'error', held: true } },
  undefined,
  'row-1'
)

/** The chat as its session wires it: the row reads whatever the hook put into the view. */
function Chat(): React.JSX.Element {
  const { view } = useNativeChatInterruptedContinuation({
    target,
    sessionId: 'chat-1',
    journalItems: [],
    submissions: [],
    isWorking: false,
    reportComposerError: () => {},
    transport: { send } as unknown as NativeChatStructuredComposerTransport,
    pending: []
  })
  return (
    <NativeChatMurcottStopContext.Provider value={view}>
      <NativeChatNoticeRow block={block} messageId="row-1" />
    </NativeChatMurcottStopContext.Provider>
  )
}

afterEach(() => {
  cleanup()
  call.mockReset()
})

it('the button asks the host to take messages again, names its row, and sends nothing', async () => {
  call.mockResolvedValue({ ok: false })
  render(<Chat />, { wrapper: TooltipProvider })
  call.mockClear()
  fireEvent.click(screen.getByRole('button', { name: 'Take messages again' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/did not work/))
  expect(call.mock.calls).toEqual([
    [target, 'agentSession.takeAgain', { sessionId: 'chat-1', itemId: 'row-1' }]
  ])
  call.mockResolvedValue({ ok: true })
  fireEvent.click(screen.getByRole('button', { name: 'Take messages again' }))
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  expect(send).not.toHaveBeenCalled()
})
