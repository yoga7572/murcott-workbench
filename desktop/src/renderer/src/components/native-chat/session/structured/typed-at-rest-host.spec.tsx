// @vitest-environment happy-dom
// From the names the host gives of itself to what the chat offers: with the host's own list, a chat of a
// CLI that is typed into queues every follow-up and sends no command but /clear. The host is pretended;
// the list is the one it answers with.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useNativeChatComposerCatalog } from '../../composer/pickers/use-native-chat-composer-catalog'
import { useNativeChatStructuredComposerTransport } from '../../composer/submit/use-native-chat-structured-composer-transport'
import { useStructuredAgentSession } from './use-structured-agent-session'

const listed: { CHAT_CAPABILITIES: string[] } = createRequire(resolve('package.json'))(
  '../core/session/capabilities.mjs'
)

const waiting = {
  messageId: 'two',
  position: 0,
  state: 'waiting',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'second words' }] }
}
let capabilities: string[] = []

beforeEach(() => {
  const answer = (result: unknown): unknown => ({ ok: true, id: '1', result, _meta: {} })
  const status = (): unknown => ({ capabilities, runtimeId: 'r' })
  const cursor = { epoch: 'e', sequence: 1 }
  const queue = { queuedMessages: [waiting], queuePause: null, nextQueuedMessageId: 'two' }
  const snapshot = {
    type: 'snapshot',
    sessionId: 's',
    fence: 1,
    commands: [{ name: 'clear', kind: 'command', description: '' }],
    ...queue,
    page: {
      epoch: 'e',
      fence: 1,
      items: [],
      removedItemIds: [],
      submissions: [],
      hasMore: false,
      liveCursor: cursor,
      nextCursor: null,
      ...queue
    }
  }
  Object.assign(window, {
    api: {
      runtime: {
        getStatus: async () => status(),
        call: async ({ method }: { method: string }) =>
          answer(method === 'status.get' ? status() : null),
        subscribe: async ({ method }: { method: string }, onEvent: (response: unknown) => void) => {
          if (method === 'agentSession.subscribe') {
            queueMicrotask(() => onEvent(answer(snapshot)))
          }
          return { unsubscribe() {} }
        }
      }
    }
  })
})
afterEach(() => {
  cleanup()
})

const open = () =>
  renderHook(() => {
    const props = {
      agent: 'claude',
      sessionId: 's',
      tabId: 't',
      target: { kind: 'local' },
      isVisible: true
    } as const
    const controller = useStructuredAgentSession({ ...props, transportEnabled: true })
    const transport = useNativeChatStructuredComposerTransport({
      props,
      controller,
      forks: {} as never,
      sendThroughLaunch: (_text, _requires, send) => send(),
      starting: false,
      transportEnabled: true,
      worktreeId: undefined,
      optionPickerRequest: null,
      setOptionPickerRequest: () => {},
      onError: () => {},
      reveal: { revealLatest: () => {}, captureRevealLatest: () => () => {} }
    })
    const menu = useNativeChatComposerCatalog(
      'claude',
      transport,
      'claude',
      controller.sessionCommands
    )
    return { controller, transport, menu }
  })

it('takes the host at its word: nothing jumps the queue, and /cost stays with the terminal', async () => {
  capabilities = listed.CHAT_CAPABILITIES
  const { result } = open()
  await waitFor(() => expect(result.current.controller.typesAtRest).toBe(true))
  expect(result.current.controller.sendFollowUp).toMatchObject({ offersChoice: false })
  expect(result.current.controller.queuedMessages.steerHead).toBeUndefined()
  await waitFor(() => expect(result.current.controller.queuedMessages.cards).toHaveLength(1))
  expect(result.current.controller.queuedMessages.cards[0]).toMatchObject({ waitsForAgent: true })
  // The list under a typed slash holds what can be sent, and nothing that would be refused.
  expect(result.current.menu.agentCommands.map(({ name }) => name)).toEqual(['clear'])
  await act(async () => {
    expect(await result.current.transport.dispatchCommand('/cost')).toMatchObject({
      handled: true,
      accepted: false,
      errorCode: 'commandBelongsInTerminal'
    })
    expect(await result.current.transport.dispatchCommand('/clear')).toMatchObject({
      handled: false
    })
  })
})
