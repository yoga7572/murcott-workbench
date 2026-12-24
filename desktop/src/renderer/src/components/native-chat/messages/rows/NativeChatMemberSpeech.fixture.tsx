import { createRef } from 'react'
import { mascotAvatar } from '../../../../../../shared/bot-avatar'
import { projectStructuredItemsToNativeChat } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { BotGroupTurn } from '../../../bots/BotGroupTurn'
import { BotGroupTranscriptRows } from '../../../bots/bot-group-transcript-rows'
import { useBotAvatarLook } from '../../../bots/bot-avatar-image'
import { NativeChatMessageList } from '../../NativeChatMessageList'
import { NativeChatTranscriptColumn } from '../../NativeChatTranscriptColumn'
import {
  LONG_REPLY,
  memberTurn,
  runs,
  says
} from './native-chat-member-speech-journal.test-fixture'

const steps = [
  says('I will look at the cache first.'),
  runs('cat .github/workflows/build.yml'),
  says(LONG_REPLY),
  runs('git status --short')
]
const items = memberTurn(steps, 'running')
const avatar = mascotAvatar('F1')

function MemberChat(): React.JSX.Element {
  const { src, outfit } = useBotAvatarLook({ id: 'bot-1', hostId: 'local', avatar })
  return (
    <div data-native-chat-root className="native-chat-appearance flex h-[860px] flex-col">
      <NativeChatMessageList
        session={{
          messages: projectStructuredItemsToNativeChat(items),
          agent: 'claude',
          sessionId: 'session',
          status: 'ready',
          readPhase: 'ready',
          hasMore: false,
          loadingEarlier: false,
          olderHistoryGeneration: 0,
          loadEarlier: async () => 'applied'
        }}
        journalItems={items}
        turnBot={{ name: 'Triage', src, outfit, fallback: 'T' }}
        isWorking
        expandSignal={false}
      />
    </div>
  )
}

/** 1 · A member's own chat: two things said around its tool rows, one with code and a wide table. */
export const ownChat = defineFixture({ width: 860, render: () => <MemberChat /> })

/** 2 · The same turn in a group. */
export const group = defineFixture({
  width: 860,
  render: () => (
    <div data-native-chat-root className="native-chat-appearance p-4">
      <NativeChatTranscriptColumn>
        <BotGroupTurn
          hostId="local"
          turn={{
            operationId: 'op',
            botId: 'bot-1',
            botName: 'Triage',
            avatar,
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
      </NativeChatTranscriptColumn>
    </div>
  )
})
