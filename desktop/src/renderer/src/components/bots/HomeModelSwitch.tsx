import { useEffect, useState } from 'react'
import { Cpu, Clock3, AlertCircle } from 'lucide-react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { useHomeReportRevision } from '@/lib/local-home-report'
import { THIS_COMPUTER_HOST_ID } from '@/lib/files/os-open/this-computer-host'
import type { Bot } from '../../../../shared/bot-types'
import type { Presence } from './local-member-presence'
import { CLAUDE_SESSION_OPTION_CATALOG } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'

type Status = {
  state: 'unavailable' | 'ready' | 'waiting' | 'restarting' | 'failed'
  model: string | null
  modelKnown?: boolean
  pendingModel: string | null
  reason?: 'turn' | 'background' | 'queue' | 'approval' | 'notReady' | 'noResume' | 'restartFailed'
}
const host = { hostId: THIS_COMPUTER_HOST_ID }
const models = CLAUDE_SESSION_OPTION_CATALOG.models
const reasonText = (reason: Status['reason'], t: ReturnType<typeof useTranslate>) => {
  switch (reason) {
    case 'turn':
      return t('resumeModel.turn', 'Wait for a reply before switching.')
    case 'background':
      return t('resumeModel.background', 'Finish background work first.')
    case 'queue':
      return t('resumeModel.queue', 'Waiting for the message queue to clear.')
    case 'approval':
      return t('resumeModel.approval', 'Answer the pending request first.')
    case 'notReady':
      return t('resumeModel.notReady', 'Check the terminal before switching.')
    case 'noResume':
      return t('resumeModel.noResume', 'No saved conversation to resume yet.')
    case 'restartFailed':
      return t(
        'resumeModel.restartFailed',
        'Resume could not be confirmed. Check the terminal and history.'
      )
    default:
      return null
  }
}

// A Home-only change is a separate, explicit action. It never edits the
// member's next-launch preference, dispatches a slash command or starts a bot.
export function HomeModelSwitch({ bot, sessionId }: { bot: Bot; sessionId: string }) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<Status>()
  const [actual, report] = useState<Presence | null>(null)
  const [choice, pick] = useState<string>()
  const [offline, setOffline] = useState(false)
  const botId = bot.id
  const optionsStamp = useHomeReportRevision(sessionId)
  const pending = status?.state === 'waiting' || status?.state === 'restarting'
  const options = bot.launch?.options
  const offered = models.filter(
    ({ id }) =>
      (!options?.effort || id !== 'haiku') && (options?.fastMode !== 'true' || id === 'opus')
  )
  const nameOf = (id: string | null) =>
    id ? (models.find((m) => m.id === id)?.label ?? id) : t('botModel.default', 'CLI default')
  const label = t('resumeModel.title', 'Switch Home model')
  const error = t(
    'resumeModel.error',
    'Could not update this chat. Check the terminal and try again.'
  )
  useEffect(() => {
    if (saving) {
      return
    }
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const inspect = async () => {
      try {
        const [next, row] = await Promise.all([
          callBotRpc<Status>(host, 'bots.chat.modelStatus', { botId, sessionId }),
          open ? callBotRpc<Presence | null>(host, 'bots.chat.presence', { botId }) : null
        ])
        if (!active) {
          return
        }
        setStatus(next)
        report(row?.sessionId === sessionId ? row : null)
        setOffline(false)
      } catch {
        if (active) {
          setOffline(true)
        }
      }
      if (active && (open || pending)) {
        timer = setTimeout(() => void inspect(), pending ? 1800 : 4000)
      }
    }
    void inspect()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [botId, sessionId, open, saving, pending, optionsStamp])
  if (!status) {
    return null
  }
  const change = async (params: { model: string | null } | { cancel: true }) => {
    if (saving) {
      return
    }
    setSaving(true)
    try {
      const result = await callBotRpc<Status>(host, 'bots.chat.switchModel', {
        botId,
        sessionId,
        ...params
      })
      setStatus(result)
      pick(undefined)
      if (result.state === 'ready') {
        setOpen(false)
      }
    } catch {
      toast.error(error)
    } finally {
      setSaving(false)
    }
  }
  const reason = reasonText(status.reason, t)
  const Icon = pending ? Clock3 : status.state === 'failed' ? AlertCircle : Cpu
  const to = nameOf(status.pendingModel)
  const message =
    status.state === 'waiting'
      ? t('resumeModel.wait', 'Waiting for {{model}}', { model: to })
      : status.state === 'restarting'
        ? t('resumeModel.starting', 'Resuming with {{model}}…', { model: to })
        : status.state === 'failed'
          ? t('resumeModel.failure', 'Last switch not confirmed')
          : null
  const unknown = t('roomPresence.missing', 'Unknown')
  const current = status.modelKnown === false ? '__unknown__' : (status.model ?? '')
  const applied = choice ?? current
  const canChoose = !offline && !pending && status.state !== 'unavailable'
  const action = 'rounded-md px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50'
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={message ?? label}
        aria-haspopup="dialog"
        className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
        data-home-model={status.state}
        onClick={() => {
          pick(undefined)
          setOpen(true)
        }}
      >
        <Icon size={13} aria-hidden className={message ? 'text-amber-600' : undefined} />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          data-model-access=""
          surface="security"
          scrollable
          busy={saving}
          className="sm:max-w-lg"
        >
          <DialogHeader>
            <DialogTitle>
              {label} · {bot.name}
            </DialogTitle>
            <DialogDescription>
              {t(
                'resumeModel.help',
                'Only this chat will restart. Claude Code resumes the same conversation when the terminal, queue and background work are idle. Group chats and defaults stay as they are.'
              )}
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">
              {t('resumeModel.launch', 'Requested at launch')}
            </dt>
            <dd className="break-words">
              {status.modelKnown === false ? unknown : nameOf(status.model)}
            </dd>
            <dt className="text-muted-foreground">
              {t('resumeModel.reported', 'Reported by CLI')}
            </dt>
            <dd className="break-words">
              {actual?.model
                ? [actual.model, actual.effort].filter(Boolean).join(' · ')
                : t('roomPresence.missing', 'Unknown')}
            </dd>
          </dl>
          {canChoose && (
            <label className="text-sm">
              {t('resumeModel.pick', 'Switch to')}
              <select
                value={applied}
                disabled={saving}
                onChange={(e) => pick(e.target.value)}
                className="mt-1 block w-full rounded-md border bg-background p-2"
              >
                <option value="">{nameOf(null)}</option>
                {current && !offered.some((m) => m.id === current) && (
                  <option value={current} disabled>
                    {status.modelKnown === false ? unknown : current}
                  </option>
                )}
                {offered.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(message || reason || offline) && (
            <div role="status" className="space-y-1 text-sm">
              {message && <p className="font-medium">{message}</p>}
              <p className="text-muted-foreground">{offline ? error : reason}</p>
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className={action}
              disabled={saving}
              onClick={() => setOpen(false)}
            >
              {t('resumeModel.close', 'Close')}
            </button>
            {status.state === 'waiting' && (
              <button
                type="button"
                disabled={offline || saving}
                className={action}
                onClick={() => void change({ cancel: true })}
              >
                {t('resumeModel.cancel', 'Cancel switch')}
              </button>
            )}
            {canChoose && (
              <button
                type="button"
                className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
                disabled={saving || applied === current}
                onClick={() => void change({ model: applied || null })}
              >
                {reason
                  ? t('resumeModel.idle', 'Switch when idle')
                  : t('resumeModel.submit', 'Resume with this model')}
              </button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
