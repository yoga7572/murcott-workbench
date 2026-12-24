import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BotGroupTurn } from '../../../../shared/bots/bot-group-schema'
import { botFallback } from '../../../../shared/bots/bot-avatar-fallback'
import { useBotAvatarLook } from './bot-avatar-image'
import type { BotChatIdentity } from './use-bot-chat-identity'

/** Who speaks in a turn of a group. The picture is the one its settings hold now, as the sidebars draw
 *  it; the turn keeps the one it ran with for a member that has since been deleted. */
export function useBotGroupTurnSpeaker(
  turn: Pick<BotGroupTurn, 'botId' | 'botName' | 'avatar' | 'avatarColor' | 'avatarOutfit'>,
  hostId: ExecutionHostId
): BotChatIdentity {
  const readListed = useCallback(
    () => readBots().find((listed) => listed.id === turn.botId && listed.hostId === hostId),
    [turn.botId, hostId]
  )
  const { avatar, avatarColor, avatarOutfit } =
    useSyncExternalStore(subscribeToBotChanges, readListed) ?? turn
  const bot = useMemo(
    () => ({ hostId, id: turn.botId, name: turn.botName, avatar, avatarColor, avatarOutfit }),
    [hostId, turn.botId, turn.botName, avatar, avatarColor, avatarOutfit]
  )
  const { src, outfit } = useBotAvatarLook(bot)
  const fallback = botFallback(bot)
  return useMemo(
    () => ({ name: turn.botName, src, outfit, fallback, showName: true }),
    [turn.botName, src, outfit, fallback]
  )
}
