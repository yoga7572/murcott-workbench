import { useId, type Ref } from 'react'
import { AlertCircle, ChevronDown, ChevronUp, Play, Send, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { QueuedMessagesPendingAction } from './use-structured-agent-session-queued-messages'
import { NativeChatPendingIcon } from './NativeChatPendingIcon'
import {
  queueBatchBlockText,
  type AgentSessionQueueBatchBlock,
  type ShownQueuePause
} from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'

/** What the host says of the pause: that Resume is at work, or why the queue waits for the person. */
function queuePauseLines(pause: ShownQueuePause | null, t: Translate): (string | null)[] {
  if (pause?.restarting) {
    return [t('components.native-chat.queuedMessages.restarting', 'Starting the CLI again…')]
  }
  return [
    queuePauseReason(pause?.reason, t),
    // The reason `ended` says this itself.
    pause?.cliGone && pause.reason !== 'ended'
      ? t(
          'components.native-chat.queuedMessages.cliGone',
          'The CLI is not running now; Resume starts it again and goes on with this conversation.'
        )
      : null
  ]
}

function queuePauseReason(reason: string | undefined, t: Translate): string | null {
  switch (reason) {
    case 'stopped':
      return t(
        'components.native-chat.queuedMessages.pausedStopped',
        'You stopped the last turn, so these have not been sent. Resume sends them in order.'
      )
    case 'error':
    case 'failed':
      return t(
        'components.native-chat.queuedMessages.pausedFailed',
        'The last turn ended with an error, so these have not been sent. Resume sends them in order.'
      )
    case 'usage':
      return t(
        'components.native-chat.queuedMessages.pausedUsageLimit',
        'The usage limit was reached, so these have not been sent. Resume once it has reset.'
      )
    case 'timeout':
      return t(
        'components.native-chat.queuedMessages.pausedTimeout',
        'The model took too long to answer the last turn, so these have not been sent. Resume sends them in order.'
      )
    case 'cancelled':
      return t(
        'components.native-chat.queuedMessages.pausedCancelled',
        'The last turn was cut short, so these have not been sent. Resume sends them in order.'
      )
    case 'ended':
      return t(
        'components.native-chat.queuedMessages.pausedEnded',
        'The CLI is no longer running, so these have not been sent. Resume starts it again, goes on with this conversation and sends them in order.'
      )
    case 'restarted':
      return t(
        'components.native-chat.queuedMessages.pausedRestarted',
        'The CLI was started again, so these have not been sent. Resume sends them in order.'
      )
    case 'not_sent':
      return t(
        'components.native-chat.queuedMessages.pausedNotSent',
        'The last message did not get into the terminal, so these have not been sent. Check the terminal tab, then resume.'
      )
    case 'unconfirmed':
      return t(
        'components.native-chat.queuedMessages.pausedUnconfirmed',
        'It is not clear whether the last message arrived, so these have not been sent. Check the terminal tab, then resume.'
      )
    case 'terminal':
      return t(
        'components.native-chat.queuedMessages.pausedTerminal',
        'The terminal tab needs a look before anything more is sent. Check it, then resume.'
      )
    default:
      return null
  }
}

export function NativeChatQueueHeader({
  foldRef,
  count,
  attentionCaption,
  pause,
  queuePending,
  clearCapable,
  expanded,
  listId,
  onToggle,
  onClearAll,
  onResume,
  sendAll
}: {
  foldRef: Ref<HTMLButtonElement>
  count: number
  attentionCaption: string | null
  pause: ShownQueuePause | null
  queuePending: QueuedMessagesPendingAction | null
  clearCapable: boolean
  expanded: boolean
  listId: string
  onToggle: () => void
  onClearAll: () => void
  onResume: () => void
  sendAll?: { block: AgentSessionQueueBatchBlock | undefined; onPress: () => void }
}): React.JSX.Element {
  const t = useTranslate()
  const reasonId = useId()
  const hasBatchAndPause = Boolean(sendAll && pause)
  const batchPending = queuePending === 'sendAll'
  const batchReason =
    sendAll?.block && !batchPending ? queueBatchBlockText(sendAll.block, t) : undefined
  const state = pause
    ? t('components.native-chat.queuedMessages.paused', 'Paused')
    : t('components.native-chat.queuedMessages.queued', 'Queued')
  const pauseLines = queuePauseLines(pause, t).filter((line) => line !== null)
  // The press goes on until the first card is sent, also after the host has answered it.
  const resuming = queuePending === 'resume' || pause?.restarting === true
  // Rows already show how many are queued; only a collapsed list needs the count.
  const hiddenCount = t('components.native-chat.queuedMessages.queuedCount', '{{count}} queued', {
    count,
    defaultValue_one: '{{count}} queued'
  })
  return (
    <div data-native-chat-dock-pinned>
      <div
        className={cn('flex items-center gap-1 px-1.5', sendAll ? 'min-h-8 flex-wrap py-1' : 'h-8')}
      >
        {count === 0 ? (
          // Only agent mail is waiting, drawn in the transcript: nothing to fold here.
          <span className="flex h-6 min-w-0 flex-1 items-center px-1.5 font-medium text-foreground">
            <span className="truncate">{state}</span>
          </span>
        ) : (
          <button
            ref={foldRef}
            type="button"
            className={cn(
              'group/queue-header flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring',
              hasBatchAndPause && 'max-w-full min-w-36 @max-xs:basis-full'
            )}
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={onToggle}
          >
            <span className="min-w-0 truncate">
              {pause && !expanded ? <span>{state} · </span> : null}
              <span className="font-medium text-foreground group-hover/queue-header:text-accent-foreground">
                {expanded ? state : hiddenCount}
              </span>
            </span>
            {expanded ? (
              <ChevronUp className="size-3 shrink-0" aria-hidden />
            ) : (
              <ChevronDown className="size-3 shrink-0" aria-hidden />
            )}
            {attentionCaption ? (
              <span className="flex min-w-0 items-center gap-1 text-destructive">
                <AlertCircle className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{attentionCaption}</span>
              </span>
            ) : null}
          </button>
        )}
        {sendAll ? (
          <Button
            type="button"
            variant="chat-tool"
            size="xs"
            className={cn('shrink-0', hasBatchAndPause && 'ml-auto')}
            disabled={Boolean(batchReason) || queuePending !== null}
            aria-describedby={batchReason ? reasonId : undefined}
            onClick={sendAll.onPress}
          >
            <NativeChatPendingIcon pending={batchPending} className="size-3">
              <Send className="size-3" />
            </NativeChatPendingIcon>
            {t('components.native-chat.queuedMessages.sendAll', 'Send all')}
          </Button>
        ) : null}
        {pause ? (
          <>
            {/* Each greys during the other: a Resume would send the cards a Clear is deleting. */}
            <Button
              type="button"
              variant="chat-tool"
              size="xs"
              disabled={!clearCapable || queuePending !== null || resuming}
              onClick={onClearAll}
            >
              <NativeChatPendingIcon pending={queuePending === 'clear'} className="size-3">
                <Trash2 className="size-3" />
              </NativeChatPendingIcon>
              {t('components.native-chat.queuedMessages.clearAll', 'Clear all')}
            </Button>
            <Button
              type="button"
              variant="default"
              size="xs"
              disabled={queuePending !== null || resuming}
              onClick={onResume}
            >
              <NativeChatPendingIcon pending={resuming} className="size-3">
                <Play className="size-3" />
              </NativeChatPendingIcon>
              {t('components.native-chat.queuedMessages.resume', 'Resume')}
            </Button>
          </>
        ) : null}
      </div>
      {pauseLines.length > 0 ? (
        <div className={cn('px-3 text-xs text-muted-foreground', !expanded && 'pb-1')}>
          {pauseLines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      {batchReason ? (
        <p id={reasonId} className={cn('px-3 text-xs text-muted-foreground', !expanded && 'pb-1')}>
          {batchReason}
        </p>
      ) : null}
    </div>
  )
}
