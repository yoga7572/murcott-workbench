import { ArrowUpRight } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { openBotGroup, BotGroupRoomUnavailableError } from '@/lib/bot-group-catalog'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import {
  selectBotLinkPrompt,
  targetBotChatLatest
} from '@/lib/agent-session/open/bot-link-item-target'
import { useNow } from '@/lib/window-activity/use-now'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { BotGroupPanelHeader } from './BotGroupPanelHeader'
import { botErrorMessage } from './bot-presentation'
import { useBotGroupMembers } from './use-bot-group-members'
import { BotAvatar } from './BotAvatar'
import { roomActivity, type RoomActivity } from './local-room-activity'

import { useLocalRoomSessions } from './use-local-room-sessions'

async function reveal(group: BotGroup, row: RoomActivity) {
  try {
    if (await openBotGroup(group, row.roomId)) {
      if (row.state === 'waiting') {
        selectBotLinkPrompt(row.sessionId)
      } else {
        targetBotChatLatest(row.sessionId)
      }
    }
  } catch (error) {
    if (!(error instanceof BotGroupRoomUnavailableError && error.userNotified)) {
      toast.error(botErrorMessage(error))
    }
  }
}

export function LocalRoomActivity({ group }: { group: BotGroup }) {
  const t = useTranslate()
  const members = useBotGroupMembers(group)
  const now = useNow(60_000)
  const sessions = useLocalRoomSessions(true)
  const items = roomActivity(group, sessions)
  const words = {
    waiting: t('roomPresence.blocked', 'Waiting for input'),
    working: t('roomPresence.busy', 'Working'),
    check: t('roomPresence.stuck', 'Check terminal')
  }
  return (
    <div
      data-room-activity=""
      className="@container scrollbar-sleek flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto pl-3.5 pr-2 py-3"
    >
      <BotGroupPanelHeader
        group={group}
        members={members}
        needsYou={items.filter((row) => row.state === 'waiting').length}
        working={items.filter((row) => row.state === 'working').length}
        quietLabel={items.length ? words.check : t('roomPresence.discussions', 'All discussions')}
        next={null}
        now={now}
        filter={null}
      />
      {items.length ? (
        <ul className="flex flex-col gap-1">
          {items.map((row) => {
            const member = members.find((bot) => bot.id === row.botId)
            const label = botGroupRoomLabel(group, row.roomId === group.id ? undefined : row.roomId)
            return (
              <li key={row.sessionId}>
                <button
                  type="button"
                  data-room-state={row.state}
                  onClick={() => void reveal(group, row)}
                  className="flex w-full items-center gap-2.5 rounded-lg p-2 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {member && <BotAvatar bot={member} className="size-7 shrink-0 rounded-full" />}
                  <span className="min-w-0 flex-1 text-xs">
                    <span className="block truncate font-medium">{member?.name ?? label}</span>
                    <span className="block truncate text-muted-foreground">
                      {words[row.state]}
                      {member ? ` · ${label}` : ''}
                    </span>
                  </span>
                  <ArrowUpRight
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="px-2 py-3 text-xs leading-5 text-muted-foreground">
          {sessions
            ? t('roomPresence.empty', 'No live requests or work reported in this group.')
            : t('roomPresence.unknown', 'Checking')}
        </p>
      )}
    </div>
  )
}
