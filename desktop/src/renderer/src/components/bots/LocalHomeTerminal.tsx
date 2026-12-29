import { useEffect, useRef, useState } from 'react'
import { SquareTerminal } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { useHomeReportRevision } from '@/lib/local-home-report'
import { useHoldLocalHomeStart } from '@/lib/local-home-start'
import { THIS_COMPUTER_HOST_ID } from '@/lib/files/os-open/this-computer-host'
import type { Bot } from '../../../../shared/bot-types'
import { memberStates, reportDetails, revealMember, type Presence } from './local-member-presence'
import { botErrorMessage } from './bot-presentation'

const read = (botId: string) =>
  callBotRpc<Presence | null>({ hostId: THIS_COMPUTER_HOST_ID }, 'bots.chat.presence', {
    botId
  }).catch(() => null)

const awaitingStart = (row: Presence | null): boolean =>
  Boolean(row?.target && (row.state === 'starting' || row.state === 'unknown'))

/** Only the visible home header inspects a terminal. A blank activity feed
 * can mean the CLI is still showing setup and has never emitted a hook. */
export function LocalHomeTerminal({ bot }: { bot: Bot }) {
  const t = useTranslate()
  const [row, setRow] = useState<Presence | null>()
  const live = useRef(false)
  const opening = useRef(false)
  const [starting, setStarting] = useState(false)
  useHoldLocalHomeStart(starting ? (row?.sessionId ?? bot.chatSessionId) : null)
  const id = bot.id
  // A resumed CLI may keep the tab and conversation but change the model.
  // Reinspect that seat as soon as the composer's host options change.
  const optionsStamp = useHomeReportRevision(bot.chatSessionId)
  useEffect(() => {
    live.current = true
    let generation = 0
    let timer: ReturnType<typeof setTimeout>
    const inspect = async () => {
      const ticket = ++generation
      clearTimeout(timer)
      if (document.hidden) {
        return
      }
      if (opening.current) {
        timer = setTimeout(() => void inspect(), 550)
        return
      }
      const next = await read(id)
      if (ticket !== generation) {
        return
      }
      if (!opening.current) {
        setRow(next)
        if (!awaitingStart(next)) {
          setStarting(false)
        }
      }
      timer = setTimeout(() => void inspect(), awaitingStart(next) ? 1500 : 4000)
    }
    const visible = () => void inspect()
    visible()
    document.addEventListener('visibilitychange', visible)
    return () => {
      live.current = false
      generation++
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [id, bot.chatSessionId, starting, optionsStamp])

  const open = async () => {
    if (opening.current || !row?.target) {
      return
    }
    opening.current = true
    try {
      const next = await read(id)
      if (!live.current) {
        return
      }
      setRow(next)
      if (!revealMember(row, next)) {
        toast.error(
          t('roomPresence.changed', 'The terminal changed. Check the member and try again.')
        )
      }
    } finally {
      opening.current = false
    }
  }
  const word = memberStates(t)[row?.state ?? (row === null ? 'unavailable' : 'unknown')]
  const label = t('roomPresence.open', 'Show terminal')
  const reports = reportDetails(t, bot, row)
  // Opening the page, viewing a role or typing a draft doesn't start a CLI.
  // Explicit setup is available before the first message (login, trust, etc).
  if (row?.state === 'unstarted' && !bot.paused) {
    const start = async () => {
      if (opening.current) {
        return
      }
      opening.current = true
      setStarting(true)
      try {
        await callBotRpc({ hostId: THIS_COMPUTER_HOST_ID }, 'bots.chat.open', { botId: id })
        const next = await read(id)
        if (live.current) {
          setRow(next)
          setStarting(awaitingStart(next))
        }
      } catch (error) {
        if (live.current) {
          setStarting(false)
          toast.error(botErrorMessage(error))
        }
      } finally {
        opening.current = false
      }
    }
    return (
      <button
        type="button"
        data-start-home={id}
        disabled={starting}
        className="flex min-w-0 max-w-full items-center gap-1 rounded-sm text-xs leading-4 text-muted-foreground hover:text-foreground"
        onClick={() => void start()}
        title={[
          t('roomPresence.first', 'Sending the first message also starts the CLI.'),
          ...reports
        ].join('\n')}
      >
        <SquareTerminal aria-hidden size={13} className="shrink-0" />
        <span className="truncate">
          {starting ? memberStates(t).starting : t('roomPresence.start', 'Start CLI')}
        </span>
      </button>
    )
  }
  return row?.target ? (
    <button
      type="button"
      data-home-terminal={row.state}
      className="flex min-w-0 max-w-full items-center gap-1 rounded-sm text-xs leading-4 text-muted-foreground hover:text-foreground"
      title={[label, ...reports].join('\n')}
      aria-description={reports.join('. ')}
      aria-label={`${label} · ${bot.name} · ${word}`}
      onClick={() => void open()}
    >
      <SquareTerminal aria-hidden size={13} className="shrink-0" />
      <span className="truncate">{[word, row.model, row.effort].filter(Boolean).join(' · ')}</span>
    </button>
  ) : (
    <span className="text-xs leading-4 text-muted-foreground">{word}</span>
  )
}
