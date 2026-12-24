// @vitest-environment happy-dom
// The chat of a CLI that its host types into only while it is at rest: what waits can be changed or
// deleted and nothing else, a pause says why, and each step after the queue is told apart.
import { cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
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
