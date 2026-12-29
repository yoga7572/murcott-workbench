import { useState } from 'react'
import { AlertCircle, AlertTriangle, Clock } from 'lucide-react'
import { GaugeMaxIcon } from '@/components/icons/GaugeMaxIcon'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUsageLimitResetClock } from '../../../../../../shared/agent-session/failures/agent-session-usage-limit'
import type { NativeChatTextBlock } from '../../../../../../shared/native-chat/native-chat-types'
import { useNativeChatMurcottStopView } from './native-chat-murcott-stop-context'

type SeatStop = NonNullable<NativeChatTextBlock['seatStop']>

/** No turn failed, so there are no words of the CLI's to show; the terminal has the rest. */
const AT_TERMINAL = {
  Icon: AlertTriangle,
  tone: 'text-chat-warning',
  atTerminal: true
} as const

function seatStopLook(
  stop: SeatStop,
  t: Translate,
  locale: string
): {
  Icon: React.ComponentType<{ className?: string }>
  tone: string
  text: string
  atTerminal?: true
} {
  switch (stop.kind) {
    case 'usage':
      return {
        Icon: GaugeMaxIcon,
        tone: 'text-chat-warning',
        text:
          stop.resetsAt === undefined
            ? t(
                'components.native-chat.seatStop.usage',
                'Usage limit reached, so this turn stopped here.'
              )
            : t(
                'components.native-chat.seatStop.usageResets',
                'Usage limit reached, so this turn stopped here. Resets {{time}}.',
                { time: formatUsageLimitResetClock(stop.resetsAt, Date.now(), locale) }
              )
      }
    case 'timeout':
      return {
        Icon: Clock,
        tone: 'text-destructive',
        text: t(
          'components.native-chat.seatStop.timeout',
          'The model took too long to answer, so this turn was not finished.'
        )
      }
    case 'error':
      return {
        Icon: AlertCircle,
        tone: 'text-destructive',
        text: t(
          'components.native-chat.seatStop.error',
          'An error ended this turn before it was finished.'
        )
      }
    case 'screen':
      return {
        ...AT_TERMINAL,
        text: t(
          'components.native-chat.seatStop.screen',
          'This command opened a screen in the terminal tab. Read it and close it there, then take messages again.'
        )
      }
    case 'unconfirmed':
      if (!stop.held) {
        return {
          ...AT_TERMINAL,
          text: t(
            'components.native-chat.seatStop.unconfirmedHistory',
            'Murcott could not confirm whether that message reached the CLI.'
          )
        }
      }
      return {
        ...AT_TERMINAL,
        text: t(
          'components.native-chat.seatStop.unconfirmed',
          'It is not clear whether the last message reached the CLI. Check the terminal tab, then take messages again. That message is not sent again.'
        )
      }
    case 'replaced':
      return {
        ...AT_TERMINAL,
        text: t(
          'components.native-chat.seatStop.replaced',
          'The CLI went over to another conversation, so what became of the last message is not known. What you say after taking messages again goes to the new one.'
        )
      }
    case 'look':
      return {
        ...AT_TERMINAL,
        text: t(
          'components.native-chat.seatStop.look',
          'This seat has stopped. Check the terminal tab, then take messages again.'
        )
      }
    case 'unreadable':
      return {
        ...AT_TERMINAL,
        text: t(
          'components.native-chat.seatStop.unreadable',
          'Part of the record of this conversation could not be read. What is in the terminal is not affected.'
        )
      }
    default:
      return {
        Icon: AlertTriangle,
        tone: 'text-destructive',
        text: t('components.native-chat.seatStop.other', 'This turn was not finished.')
      }
  }
}

/** Why a turn ended without its answer, in plain words and the CLI's own, and the way to go on. */
export function NativeChatSeatStopRow({
  stop,
  messageId
}: {
  stop: SeatStop
  messageId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const { Icon, tone, text, atTerminal } = seatStopLook(stop, t, useIntlLocale())
  const { takeAgain } = useNativeChatMurcottStopView()
  const [press, setPress] = useState<'idle' | 'asked' | 'failed'>('idle')
  const { itemId } = stop
  const onPress =
    stop.held && itemId !== undefined && takeAgain
      ? async (): Promise<void> => {
          setPress('asked')
          setPress((await takeAgain(itemId)) ? 'idle' : 'failed')
        }
      : null
  return (
    <div
      data-native-chat-message-id={messageId}
      className="space-y-1 rounded-md border border-border bg-muted/20 p-3 text-sm"
    >
      <div className="flex items-start gap-2">
        <span aria-hidden="true" className={tone}>
          <Icon className="mt-0.5 size-4 shrink-0" />
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className={tone}>{text}</p>
          {atTerminal ? null : (
            <p className="whitespace-pre-wrap text-chat-foreground-faint [overflow-wrap:anywhere]">
              {stop.reason
                ? t('components.native-chat.seatStop.reason', 'The CLI said: {{reason}}', {
                    reason: stop.reason
                  })
                : t('components.native-chat.seatStop.noReason', 'The CLI gave no reason.')}
            </p>
          )}
          {stop.oldTabKept ? (
            <p>
              {t(
                'components.native-chat.seatStop.oldTabKept',
                'Something is still running in the old terminal tab, so it was left open. The CLI started again in a new tab beside it.'
              )}
            </p>
          ) : null}
        </div>
        {onPress ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={press === 'asked'}
                onClick={() => void onPress()}
              >
                {t('components.native-chat.seatStop.takeAgain', 'Take messages again')}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {t(
                'components.native-chat.seatStop.takeAgainTip',
                'Lets this seat take messages again. It does not send anything for you.'
              )}
            </TooltipContent>
          </Tooltip>
        ) : null}
      </div>
      {press === 'failed' && onPress ? (
        <p role="alert" className="text-destructive">
          {t(
            'components.native-chat.seatStop.takeAgainFailed',
            'That did not work. Try again, or look at the terminal tab.'
          )}
        </p>
      ) : null}
    </div>
  )
}
