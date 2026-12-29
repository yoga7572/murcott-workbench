// @vitest-environment happy-dom
// The chat of a CLI that its host types into only while it is at rest: what waits can be changed or
// deleted and nothing else, a pause says why, and each step after the queue is told apart.
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useStructuredAgentSessionHostTypesAtRest } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type {
  AgentSessionQueuedMessage,
  AgentSessionQueuePause
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { nativeChatSendFollowUp } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { structuredAgentSessionDeliveryNotices } from '../session/structured/delivery/structured-agent-session-delivery-notices'
import { structuredAgentSessionSentMessage } from '../session/structured/delivery/structured-agent-session-sent-message'
import { useStructuredAgentSessionDeliveryNotices } from '../session/structured/delivery/use-structured-agent-session-delivery-notices'
import { NativeChatQueuedMessageList } from './NativeChatQueuedMessageList'
import { structuredAgentSessionSendQueues } from './structured-agent-session-queue-request'
import { useStructuredAgentSessionQueuedMessages } from './use-structured-agent-session-queued-messages'

const failed = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: failed } }))
const proof = vi.hoisted(() => vi.fn<() => Promise<boolean[]>>())
vi.mock(import('@/runtime/rpc/compatibility/runtime-capability-proof'), async (original) => ({
  ...(await original()),
  runtimeEnvironmentSupportsCapabilities: proof
}))
afterEach(cleanup)

type Args = Parameters<typeof useStructuredAgentSessionQueuedMessages>[0]
const waiting: AgentSessionQueuedMessage = {
  messageId: 'two',
  position: 0,
  state: 'waiting',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'second words' }] }
}
const args: Args = {
  enabled: true,
  queuedMessages: [waiting],
  queuePause: null,
  submissions: [],
  hasPendingPrompt: false,
  isWorking: true,
  steerInterrupts: false,
  typesAtRest: true,
  stopping: false,
  transcriptShown: true,
  composerScopeKey: undefined,
  editTransport: {
    target: { kind: 'local' },
    sessionId: 'session',
    capable: true,
    write: async () => ({ kind: 'dropped' })
  },
  admit: () => null,
  capturePresentation: () => () => false,
  mutate: async () => null
}

function Queue(props: Args): React.JSX.Element {
  const controller = useStructuredAgentSessionQueuedMessages(props)
  return (
    <TooltipProvider>
      <NativeChatQueuedMessageList controller={controller} chatWorktreeId={null} />
    </TooltipProvider>
  )
}

it('offers only Edit and Delete on a waiting message, while the agent works and while it rests', () => {
  const view = render(<Queue {...args} />)
  for (const isWorking of [true, false]) {
    view.rerender(<Queue {...args} isWorking={isWorking} />)
    expect(screen.getByText('second words')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Edit message' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy()
    expect(document.querySelector('[data-queued-message-send]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Steer|Send/ })).toBeNull()
  }
})

it('draws no Steer or Send while the host has not yet said that it types at rest', async () => {
  const host = { kind: 'environment', environmentId: 'here' } as const
  let answer = (_supported: boolean[]): void => {}
  proof.mockImplementation(() => new Promise((done) => (answer = done)))
  const Chat = (props: Args): React.JSX.Element => (
    <Queue {...props} typesAtRest={useStructuredAgentSessionHostTypesAtRest(host)} />
  )
  // The chat is shown anew each time the person comes back from the terminal tab.
  for (const shown of [
    { isWorking: true },
    { isWorking: false, queuePause: { reason: 'error' } }
  ]) {
    const view = render(<Chat {...args} {...(shown as Partial<Args>)} />)
    expect(screen.getByText('second words')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Steer|Send/ })).toBeNull()
    await act(async () => answer([true]))
    expect(screen.queryByRole('button', { name: /Steer|Send/ })).toBeNull()
    view.unmount()
  }
  // One that says it does not is as it was.
  render(<Chat {...args} />)
  await act(async () => answer([false]))
  expect(screen.getByRole('button', { name: /Steer|Send/ })).toBeTruthy()
})

it('has no shortcut that sends a waiting message ahead', () => {
  const { result } = renderHook(useStructuredAgentSessionQueuedMessages, { initialProps: args })
  expect(result.current.steerHead).toBeUndefined()
})

it.each([
  ['stopped', /You stopped the last turn/],
  ['error', /ended with an error/],
  ['usage', /usage limit/],
  ['timeout', /took too long/],
  ['cancelled', /cut short/],
  ['ended', /no longer running.*Resume starts it again/],
  ['restarted', /started again/],
  ['not_sent', /did not get into the terminal/],
  ['unconfirmed', /not clear whether the last message arrived/],
  ['terminal', /needs a look/]
] satisfies [AgentSessionQueuePause['reason'], RegExp][])(
  'says why the queue waits: %s, with Resume beside it',
  (reason, words) => {
    render(<Queue {...args} isWorking={false} queuePause={{ reason }} />)
    expect(screen.getByText(words)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Resume' })).toBeTruthy()
  }
)

it('says of the message the host is typing that it is being sent, and offers nothing on it', () => {
  const next = { ...waiting, messageId: 'three', position: 1 }
  render(<Queue {...args} queuedMessages={[{ ...waiting, state: 'sending' }, next]} />)
  const [typed, waits] = [...document.querySelectorAll('li')]
  expect(typed?.textContent).toMatch(/Sending…/)
  expect(typed?.querySelector('button')).toBeNull()
  expect(waits?.textContent).not.toMatch(/Sending/)
  expect(waits?.querySelectorAll('button')).toHaveLength(2)
})

it('says that the CLI is being started again in place of the reason, and neither Resume nor Clear all can be pressed', () => {
  const pause = { reason: 'timeout', restarting: true } as const
  const view = render(<Queue {...args} isWorking={false} queuePause={pause} />)
  expect(screen.getByText('Starting the CLI again…')).toBeTruthy()
  expect(screen.queryByText(/took too long/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Resume' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: 'Clear all' })).toHaveProperty('disabled', true)
  view.rerender(<Queue {...args} isWorking={false} queuePause={{ reason: 'timeout' }} />)
  expect(screen.queryByText('Starting the CLI again…')).toBeNull()
  expect(screen.getByRole('button', { name: 'Resume' })).toHaveProperty('disabled', false)
  expect(screen.getByRole('button', { name: 'Clear all' })).toHaveProperty('disabled', false)
})

it('says that the CLI is not running after the reason the queue waits, and only once', () => {
  const view = render(
    <Queue {...args} isWorking={false} queuePause={{ reason: 'timeout', cliGone: true }} />
  )
  expect(screen.getByText(/took too long/)).toBeTruthy()
  expect(screen.getByText(/The CLI is not running now; Resume starts it again/)).toBeTruthy()
  view.rerender(
    <Queue {...args} isWorking={false} queuePause={{ reason: 'ended', cliGone: true }} />
  )
  expect(screen.getByText(/no longer running.*Resume starts it again/)).toBeTruthy()
  expect(screen.queryByText(/not running now/)).toBeNull()
})

it('says so when something went wrong again during Resume, and is silent when nothing was paused', async () => {
  const press = async (
    value: { resumed: boolean; pausedAgain?: true },
    stillShown = true
  ): Promise<void> => {
    failed.mockClear()
    const { result } = renderHook(useStructuredAgentSessionQueuedMessages, {
      initialProps: {
        ...args,
        queuePause: { reason: 'error' },
        capturePresentation: () => () => stillShown,
        mutate: async <T,>() => value as T
      }
    })
    await act(async () => {
      await result.current.resume?.()
    })
  }
  await press({ resumed: false, pausedAgain: true })
  expect(failed.mock.calls).toEqual([[expect.stringMatching(/went wrong again/)]])
  // The person has gone to another chat since: nothing is said there of this one.
  await press({ resumed: false, pausedAgain: true }, false)
  expect(failed).not.toHaveBeenCalled()
  await press({ resumed: false })
  expect(failed).not.toHaveBeenCalled()
  await press({ resumed: true })
  expect(failed).not.toHaveBeenCalled()
})

it('queues every follow-up, so no other way to send is offered', () => {
  const queue = {
    capability: 'supported' as const,
    followUpsQueue: false,
    typesAtRest: true,
    isWorking: true,
    stopping: false,
    session: { queuedMessages: null },
    prompts: []
  }
  expect(nativeChatSendFollowUp((alt) => structuredAgentSessionSendQueues(queue, alt))).toEqual({
    action: 'queue',
    offersChoice: false
  })
})

const submission = (
  clientMessageId: string,
  dispatchState: AgentJournalSubmission['dispatchState'],
  more: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: clientMessageId,
  dispatchState,
  providerItemId: null,
  reason: null,
  submittedAt: 1,
  resolvedAt: dispatchState === 'pending' ? null : 3,
  handoverRecorded: true,
  handedOverAt: 2,
  ...more
})
const noticesOf = (
  submissions: AgentJournalSubmission[],
  sendAgain?: (clientMessageId: string) => void
) => {
  const notices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions,
    agentName: 'Claude',
    startFailures: [],
    ...(sendAgain ? { sendAgain } : {})
  })
  return (id: string) => notices.get(agentJournalSubmissionKey(id))
}

it('keeps a partially pasted draft out of the retry action', () => {
  const notice = noticesOf(
    [submission('pasted', 'unknown', { reason: 'delivery_interrupted' })],
    vi.fn()
  )('pasted')
  expect(notice?.text).toContain('Check the terminal for a draft')
  expect(notice?.onSendAgain).toBeUndefined()
})

it('tells typed, received, unconfirmed and not sent apart, and sends again only when pressed', () => {
  const sendAgain = vi.fn()
  const notice = noticesOf(
    [
      submission('typed', 'pending'),
      submission('received', 'accepted'),
      submission('doubt', 'unknown', { reason: 'event_timeout' }),
      submission('refused', 'rejected', { rejection: { kind: 'notDelivered' } })
    ],
    sendAgain
  )
  expect(notice('typed')).toMatchObject({
    waiting: true,
    text: expect.stringMatching(/In the terminal/)
  })
  expect(notice('typed')?.onSendAgain).toBeUndefined()
  expect(notice('received')).toBeUndefined()
  expect(notice('doubt')?.text).toMatch(/Not clear whether this arrived. Check the terminal tab/)
  expect(notice('refused')?.text).toMatch(/not delivered/)
  expect(sendAgain).not.toHaveBeenCalled()
  notice('doubt')?.onSendAgain?.()
  notice('refused')?.onSendAgain?.()
  expect(sendAgain.mock.calls).toEqual([['doubt'], ['refused']])
})

it('takes the button away once the same words went out again', () => {
  const again = submission('again', 'accepted', { payloadFingerprint: 'doubt', submittedAt: 9 })
  const doubt = noticesOf([submission('doubt', 'unknown'), again], vi.fn())
  expect(doubt('doubt')?.text).toBeDefined()
  expect(doubt('doubt')?.onSendAgain).toBeUndefined()
  // One that was not sent gives its place to the later copy altogether.
  expect(noticesOf([submission('doubt', 'rejected'), again], vi.fn())('doubt')).toBeUndefined()
})

it('leaves other hosts as they were', () => {
  const notice = noticesOf([submission('typed', 'pending'), submission('doubt', 'unknown')])
  expect(notice('typed')).toEqual({ sending: true })
  expect(notice('doubt')).toBeUndefined()
})

it('sends the very words and pictures of the message again', () => {
  const item = {
    itemId: agentJournalSubmissionKey('doubt'),
    body: {
      kind: 'message',
      role: 'user',
      blocks: [
        { type: 'image-ref', path: '/kept/a.png' },
        { type: 'text', text: '  as typed\n' }
      ]
    }
  } as unknown as AgentJournalRenderItem
  expect(structuredAgentSessionSentMessage([item], 'doubt')).toEqual({
    text: '  as typed\n',
    attachments: [{ path: '/kept/a.png', previewUri: '/kept/a.png' }]
  })
  expect(structuredAgentSessionSentMessage([item], 'other')).toBeNull()
})

it('says it was sent again while a copy is out, waits or went, and takes the button away', () => {
  for (const state of ['unknown', 'rejected'] as const) {
    const out = noticesOf(
      [submission('doubt', state, { sentAgain: { copy: 0, out: true } })],
      vi.fn()
    )('doubt')
    expect(out?.text).toMatch(/You had it sent again/)
    expect(out?.onSendAgain).toBeUndefined()
    // Taken back from the queue: it may be asked for once more.
    const back = noticesOf(
      [submission('doubt', state, { sentAgain: { copy: 0, out: false } })],
      vi.fn()
    )('doubt')
    expect(back?.onSendAgain).toBeDefined()
  }
})

it('gives the message in doubt a button that sends its words through the chat, and two presses ask for one copy', () => {
  const send = vi.fn()
  const doubt = submission('doubt', 'unknown', { reason: 'event_timeout' })
  const journalItems = [
    {
      itemId: agentJournalSubmissionKey('doubt'),
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: '/clear' }] }
    }
  ] as unknown as AgentJournalRenderItem[]
  const { result } = renderHook(() =>
    useStructuredAgentSessionDeliveryNotices({
      pending: [],
      submissions: [doubt],
      agentName: 'Claude',
      startFailures: [],
      messages: [],
      typesAtRest: true,
      journalItems,
      send
    } as unknown as Parameters<typeof useStructuredAgentSessionDeliveryNotices>[0])
  )
  expect(send).not.toHaveBeenCalled()
  const press = result.current.get(agentJournalSubmissionKey('doubt'))?.onSendAgain
  press?.()
  press?.()
  // Before the host has answered the button is still there. It knows the copy by its id and takes it once.
  const ids = send.mock.calls.map(([, , request]) => request?.clientMessageId)
  expect(send.mock.calls[0]?.slice(0, 2)).toEqual(['/clear', []])
  expect(ids).toEqual(['doubt:again:0', 'doubt:again:0'])
})
