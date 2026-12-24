// @vitest-environment happy-dom
import { createRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { projectStructuredItemsToNativeChat } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { botFallback } from '../../../../../../shared/bots/bot-avatar-fallback'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import { BotGroupTurn } from '../../../bots/BotGroupTurn'
import { BotGroupTranscriptRows } from '../../../bots/bot-group-transcript-rows'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import {
  LONG_REPLY,
  memberTurn,
  runs,
  says
} from './native-chat-member-speech-journal.test-fixture'

vi.mock('@/lib/window-activity/use-window-active', () => ({
  useWindowActive: (enabled: boolean) => enabled
}))
// The list draws only the rows its viewport holds.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 800, 600)
  )
})
afterEach(() => {
  cleanup()
  setBotHostListing({ hosts: [], updateNeeded: [] })
  vi.restoreAllMocks()
})

function listMember(avatar: string) {
  const bot = makeTestBot({ id: 'bot-1', name: 'Ada', avatar })
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  publishBots([bot], { threadReplies: false, webhooks: false }, 'local')
  return bot
}

function ownChat(items: AgentJournalRenderItem[], avatar = '🦊', named = true) {
  const bot = listMember(avatar)
  return render(
    <TooltipProvider>
      <NativeChatMessageList
        session={{
          messages: projectStructuredItemsToNativeChat(items),
          agent: 'claude',
          sessionId: 's1',
          status: 'ready',
          readPhase: 'ready',
          hasMore: false,
          loadingEarlier: false,
          olderHistoryGeneration: 0,
          loadEarlier: async () => 'applied'
        }}
        journalItems={items}
        turnBot={named ? { name: bot.name, src: null, fallback: botFallback(bot) } : null}
        isWorking={items.some(({ body }) => body.kind === 'turn' && body.state === 'running')}
        expandSignal={false}
      />
    </TooltipProvider>
  ).container
}

function groupChat(items: AgentJournalRenderItem[], avatar = '🦊') {
  listMember(avatar)
  return render(
    <TooltipProvider>
      <BotGroupTurn
        hostId="local"
        turn={{
          operationId: 'op',
          botId: 'bot-1',
          botName: 'Ada',
          // What the member wore when the turn ran.
          avatar: '🐢',
          agent: 'claude',
          sessionId: 'bot-group-member-1',
          frozenItems: items
        }}
        files={null}
        roomLinks={{ onLinkClick: undefined, request: () => {}, rootRef: createRef() }}
        roomRows={new BotGroupTranscriptRows()}
        tabId="room-tab"
        isVisible
        onStop={() => {}}
        onReply={() => {}}
        scrollMessageToTop={() => {}}
      />
    </TooltipProvider>
  ).container
}

const all = (root: ParentNode, selector: string) => [...root.querySelectorAll(selector)]
const bubbles = (root: ParentNode) => all(root, '[data-native-chat-member-bubble]')
const names = (root: ParentNode) =>
  all(root, '[data-native-chat-member-name]').map((name) => name.textContent)
/** Every place the member's emoji face is drawn, in its words or on the turn's line. */
const faces = (root: ParentNode, face: string) =>
  all(root, 'span').filter((tile) => tile.childElementCount === 0 && tile.textContent === face)

const TWO_THINGS_SAID = [says('First I look.'), runs('ls'), says('Now it works.'), runs('pwd')]

describe.each([
  ['its own chat', ownChat],
  ['a group', groupChat]
])("a member's words in %s", (_where, chat) => {
  it('have its avatar, its name and a bubble', () => {
    const root = chat(memberTurn([says('It passes.')], 'completed'))
    expect(bubbles(root).map((bubble) => bubble.textContent)).toEqual(['It passes.'])
    expect(names(root)).toEqual(['Ada'])
    const speech = root.querySelector('[data-native-chat-member-speech]')!
    expect(faces(speech, '🦊')).toHaveLength(1)
    // The avatar's column comes first, then the name above the bubble.
    expect(speech.firstElementChild!.textContent).toBe('🦊')
    expect(speech.lastElementChild!.firstElementChild!.textContent).toBe('Ada')
    expect(speech.lastElementChild!.lastElementChild).toBe(bubbles(root)[0])
  })

  it('keep tool rows and the time line outside the bubbles', () => {
    const root = chat(memberTurn(TWO_THINGS_SAID, 'running'))
    expect(bubbles(root).map((bubble) => bubble.textContent)).toEqual([
      'First I look.',
      'Now it works.'
    ])
    expect(root.textContent).toContain('pwd')
    const status = root.querySelector('[data-native-chat-turn-status]')!
    expect(status.closest('[data-native-chat-member-speech]')).toBeNull()
  })

  it('show the avatar and the name once in a turn', () => {
    const root = chat(memberTurn(TWO_THINGS_SAID, 'running'))
    expect(bubbles(root)).toHaveLength(2)
    expect(names(root)).toEqual(['Ada'])
    expect(faces(root, '🦊')).toHaveLength(1)
  })

  it('leave the avatar on the time line until the member has said something', () => {
    const root = chat(memberTurn([runs('ls')], 'running'))
    expect(bubbles(root)).toHaveLength(0)
    expect(faces(root.querySelector('[data-native-chat-turn-status]')!, '🦊')).toHaveLength(1)
  })

  it("wear the avatar the member's settings hold", () => {
    const root = chat(memberTurn([says('It passes.')], 'completed'), '🐙')
    expect(faces(root, '🐙')).toHaveLength(1)
    expect(faces(root, '🐢')).toHaveLength(0)
  })

  // Nothing is laid out here: a real window has to show the widths.
  it('give code and tables a scroller of their own and the bubble the whole column', () => {
    const root = chat(memberTurn([says(LONG_REPLY)], 'completed'))
    const bubble = bubbles(root)[0]!
    const code = bubble.querySelector('pre')!
    expect(code.className).toContain('overflow-x-auto')
    expect(code.className).toContain('max-w-full')
    const table = bubble.querySelector('table')!.parentElement!
    expect(table.className).toContain('overflow-x-auto')
    expect(table.className).toContain('max-w-full')
    const widths = bubble.className.split(' ').filter((name) => /^(min-w|max-w|w)-/.test(name))
    expect(widths.sort()).toEqual(['max-w-full', 'min-w-0', 'w-fit'])
  })
})

it('names the member again in its next turn', () => {
  const items = [
    ...memberTurn([says('One.')], 'completed', 'a'),
    ...memberTurn([says('Two.')], 'completed', 'b')
  ].map((item, index) => ({ ...item, sequence: index + 1, observedAt: index + 1 }))
  expect(names(ownChat(items))).toEqual(['Ada', 'Ada'])
})

it('leaves a chat without a member as it was', () => {
  const root = ownChat(memberTurn([says('It passes.')], 'completed'), '🦊', false)
  expect(root.textContent).toContain('It passes.')
  expect(bubbles(root)).toHaveLength(0)
})

it('keeps the changed files card and a failure outside the bubbles', () => {
  const edit = {
    ...runs(''),
    name: 'Edit',
    input: { file_path: '/w/a.ts', old_string: '1', new_string: '2' }
  } as AgentJournalRenderItem['body']
  const failure: AgentJournalRenderItem['body'] = {
    kind: 'message',
    role: 'system',
    blocks: [{ type: 'text', text: 'The CLI ended.', presentation: 'error' }]
  }
  const root = ownChat(memberTurn([edit, says('Changed.'), failure], 'completed'))
  expect(root.textContent).toContain('1 changed file')
  expect(root.textContent).toContain('The CLI ended.')
  expect(bubbles(root).map((bubble) => bubble.textContent)).toEqual(['Changed.'])
})
