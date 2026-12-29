import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { BotGroupMessage } from '../../../../shared/bots/bot-group'

type Turn = BotGroupMessage['turns'][number]

// Use the turns captured on this post. The current roster and the default
// reply picker can both change while an older message is still visible.
function receipt(turn: Turn, t: Translate): string {
  if (
    turn.revoked ||
    turn.outcome === 'cancellation' ||
    turn.failure?.code === 'groupTurnInactive'
  ) {
    return t('roomReceipt.stopped', 'Stopped')
  }
  if (turn.error || turn.failure || turn.outcome === 'failure' || turn.outcome === 'interruption') {
    return t('roomReceipt.missing', 'No confirmed reply')
  }
  if (turn.outcome === 'success') {
    return turn.reply?.trim()
      ? t('roomReceipt.replied', 'Replied')
      : t('roomReceipt.noText', 'Ended without a reply')
  }
  if (turn.outcome || turn.reply !== undefined) {
    return t('roomReceipt.unconfirmed', 'Unconfirmed')
  }
  return t('roomReceipt.pending', 'Awaiting reply')
}

export function RoomReceipt({ message }: { message: BotGroupMessage }) {
  const t = useTranslate()
  const turns = message.turns.filter((turn) => !turn.mailbox)
  if (!turns.length) {
    return null
  }
  const scope = t(
    'roomReceipt.scope',
    'These are the recipients of this turn. Later turns can include earlier room messages.'
  )
  return (
    <div
      data-room-receipt=""
      title={scope}
      aria-description={scope}
      className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 pt-1 text-[11px] leading-4 text-muted-foreground"
    >
      {turns.map((turn) => (
        <span key={turn.operationId} className="min-w-0 truncate" dir="auto">
          <bdi>{turn.botName}</bdi> · {receipt(turn, t)}
        </span>
      ))}
    </div>
  )
}
