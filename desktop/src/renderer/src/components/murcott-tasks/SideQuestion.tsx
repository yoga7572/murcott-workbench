import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { canAskAside } from '@/lib/task-catalog'
import { useTaskTerminal } from './open-seat-terminal'
import { useTaskLineContext } from './task-line-context'

/** The draft stays in this renderer. Only the dispatch identity goes to the host. */
export function SideQuestion({
  task,
  target,
  current,
  draft,
  setDraft,
  onBack
}: {
  task: string
  target: { ref: string; round: number }
  current: boolean
  draft: string
  setDraft: (value: string) => void
  onBack: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { project } = useTaskLineContext()
  const terminal = useTaskTerminal({ task, ref: target.ref, aside: true })
  const [copying, setCopying] = useState(false)
  const [status, setStatus] = useState('')
  const active = useRef(false)
  useEffect(() => {
    active.current = current
    return () => {
      active.current = false
    }
  }, [current])
  const unavailable = t(
    'components.murcottTasks.btw.unavailable',
    'The original Claude Code terminal is not available for this question. Nothing was sent.'
  )
  const invalid = Array.from(draft).some((c) => {
    const n = c.charCodeAt(0)
    return n < 32 || (n >= 127 && n <= 159) || n === 0x2028 || n === 0x2029
  })
  const question = draft.trim().replace(/^\/btw(?:\s+|$)/, '')
  const busy = copying || terminal.busy
  const copy = async (): Promise<void> => {
    if (!current || busy || invalid || !question) {
      return
    }
    setCopying(true)
    setStatus('')
    try {
      const verified = await canAskAside(project, task, target.ref)
      if (verified !== true || !active.current) {
        setStatus(unavailable)
        return
      }
      await navigator.clipboard.writeText(`/btw ${question}`)
      setStatus(
        t(
          'components.murcottTasks.btw.copied',
          'Copied. Paste and send it yourself in the original Claude Code terminal.'
        )
      )
    } catch {
      setStatus(
        t(
          'components.murcottTasks.btw.copyFailed',
          'Could not copy the question. Nothing was sent.'
        )
      )
    } finally {
      setCopying(false)
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        {t(
          'components.murcottTasks.btw.help',
          'Type /btw and your question in the original Claude Code terminal. Read the answer there. This draft is not sent or saved.'
        )}
      </p>
      <Textarea
        aria-label={t('components.murcottTasks.btw.draft', 'Side question draft')}
        value={draft}
        disabled={busy}
        onChange={(event) => {
          setDraft(event.target.value)
          setStatus('')
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!current || busy} onClick={() => void terminal.open()}>
          {t('components.murcottTasks.btw.open', 'Return to the round {{n}} terminal', {
            n: target.round
          })}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!current || busy || !question || invalid}
          onClick={() => void copy()}
        >
          {t('components.murcottTasks.btw.copy', 'Copy /btw question')}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onBack}>
          {t('components.murcottTasks.btw.back', 'Back to task')}
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {!current
          ? unavailable
          : invalid
            ? t(
                'components.murcottTasks.btw.singleLine',
                'Only a single line of plain text can be copied.'
              )
            : terminal.problem || status}
      </p>
    </div>
  )
}
