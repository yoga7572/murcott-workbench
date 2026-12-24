// @vitest-environment happy-dom
// From the names the host gives of itself to what the chat offers: with the host's own list, a chat of a
// CLI that is typed into queues every follow-up and sends no command but /clear. The host is pretended;
// the list is the one it answers with.
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { NativeChatPickerMenu } from '../../composer/pickers/NativeChatAutocompleteMenus'
import { useNativeChatComposerCatalog } from '../../composer/pickers/use-native-chat-composer-catalog'
import { useNativeChatComposerCommandPicker } from '../../composer/pickers/use-native-chat-composer-command-picker'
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
// One for each test: what was read of a chat is kept for its next mount.
let sessionId = ''
let opened = 0
let commands: unknown[] = []
let asked: string[] = []
/** The page reads the history first and is then sent changes alone, as this host does. */
let readsHistory = false

beforeEach(() => {
  sessionId = `s${++opened}`
  commands = [{ name: 'clear', kind: 'command', description: '' }]
  asked = []
  readsHistory = false
  const answer = (result: unknown): unknown => ({ ok: true, id: '1', result, _meta: {} })
  const status = (): unknown => ({ capabilities, runtimeId: 'r' })
  const cursor = { epoch: 'e', sequence: 1 }
  const queue = { queuedMessages: [waiting], queuePause: null, nextQueuedMessageId: 'two' }
  const page = {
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
  const batch = { cursor, items: [], removedItemIds: [], submissions: [] }
  const opening = (): unknown =>
    readsHistory
      ? { type: 'batch', sessionId, batch, fence: 1, working: true, commands, ...queue }
      : { type: 'snapshot', sessionId, fence: 1, commands, ...queue, page }
  Object.assign(window, {
    api: {
      runtime: {
        getStatus: async () => status(),
        call: async ({ method }: { method: string }) => {
          asked.push(method)
          if (method === 'status.get') {
            return answer(status())
          }
          return answer(
            method === 'agentSession.history' && readsHistory ? { ok: true, page } : null
          )
        },
        subscribe: async ({ method }: { method: string }, onEvent: (response: unknown) => void) => {
          if (method === 'agentSession.subscribe') {
            queueMicrotask(() => onEvent(answer(opening())))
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

const editor = {
  textareaRef: { current: null },
  setDraft: () => {},
  setCaret: () => {},
  setActiveSuggestion: () => {}
}
const open = (draft = '') =>
  renderHook(() => {
    const props = {
      agent: 'claude',
      sessionId,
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
    const { picker } = useNativeChatComposerCommandPicker({
      agent: 'claude',
      terminalTabId: 't',
      draftScopeKey: sessionId,
      draft,
      caret: draft.length,
      recalledFromHistory: false,
      disabled: false,
      isComposing: () => false,
      structuredTransport: transport,
      room: undefined,
      setNotice: () => {},
      editor
    })
    return { controller, transport, menu, picker }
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

it.each([true, false])(
  'lists under a lone slash what the host can send, with no skills and nothing loading (history read first: %s)',
  async (historyFirst) => {
    capabilities = listed.CHAT_CAPABILITIES
    readsHistory = historyFirst
    const { result } = open('/')
    await waitFor(() => expect(result.current.picker.autocomplete.mode).toBe('slash'))
    const { autocomplete, listboxId } = result.current.picker
    render(
      <NativeChatPickerMenu
        autocomplete={autocomplete as Extract<typeof autocomplete, { mode: 'slash' }>}
        activeIndex={0}
        listboxId={listboxId}
        onChoose={() => {}}
        onRetry={() => {}}
      />
    )
    expect(screen.getAllByRole('option').map((row) => row.textContent)).toEqual([
      expect.stringContaining('/clear')
    ])
    expect(document.body.textContent).not.toMatch(/skills/i)
    expect(asked).not.toContain('skills.discover')
  }
)

it('lists no skill that is reported to it either, since the chat cannot send one', async () => {
  capabilities = listed.CHAT_CAPABILITIES
  commands = [...commands, { name: 'review', kind: 'skill', description: 'Looks at a change' }]
  const { result } = open('/')
  await waitFor(() => expect(result.current.picker.autocomplete.mode).toBe('slash'))
  expect(result.current.menu.sessionSkills).toEqual([])
  expect(JSON.stringify(result.current.picker.autocomplete)).not.toContain('review')
})

it('has no menu under a slash while the host names no command it can send', async () => {
  capabilities = listed.CHAT_CAPABILITIES
  commands = []
  const { result } = open('/')
  await waitFor(() => expect(result.current.controller.queuedMessages.cards).toHaveLength(1))
  expect(result.current.picker.autocomplete).toEqual({ mode: 'none' })
})
