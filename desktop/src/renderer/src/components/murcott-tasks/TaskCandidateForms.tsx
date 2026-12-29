import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { CandidateCard, SeatOffer } from './task-contract'
import { SeatSelect } from './SeatSelect'
import { useTaskLineContext } from './task-line-context'
import { readRefusal } from './task-refusal-copy'
import { TaskWriteProblem } from './TaskWriteProblem'
import { useTaskWrite } from './use-task-write'

type CandidateFormProps = { task: string; card: CandidateCard; onDone: () => void }

const FORM_CLASS = 'flex min-w-0 flex-col gap-2 border-t border-border pt-3'

function FormActions({
  submit,
  disabled,
  busy,
  onCancel,
  children
}: {
  submit: string
  disabled: boolean
  busy: boolean
  onCancel: () => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <Button type="submit" size="sm" disabled={disabled || busy}>
        {submit}
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
        {t('components.murcottTasks.cancel', 'Cancel')}
      </Button>
      {children}
    </div>
  )
}

/** `seen` and `judged`: the unresolved counterexamples and last verdict on the screen now. */
export function ReturnForm({
  task,
  card,
  seen,
  judged,
  onDone
}: CandidateFormProps & { seen: string[]; judged: string | null }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [reason, setReason] = useState('')
  // What was on the screen when the form opened. One that lands while the person writes makes the
  // host refuse, and is only then counted as seen.
  const [basis, setBasis] = useState<{ seen: string[]; judged: string | null } | null>({
    seen,
    judged
  })
  if (basis === null) {
    setBasis({ seen, judged })
  }
  const judge = useTaskWrite('tasks.judge', `${card.cand} FAIL`)
  const submit = async (): Promise<void> => {
    const outcome = await judge.run({
      task,
      cand: card.cand,
      verdict: 'FAIL',
      text: reason,
      seen: basis?.seen ?? seen,
      judged: basis ? basis.judged : judged
    })
    if (outcome.ok) {
      onDone()
    } else if (readRefusal(outcome.error)?.code === 'stale') {
      setBasis(null)
    }
  }
  return (
    <form
      className={FORM_CLASS}
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <Label htmlFor={id} variant="settings">
        {t('components.murcottTasks.candidate.reason', 'What has to change')}
      </Label>
      <Textarea
        id={id}
        autoFocus
        value={reason}
        disabled={judge.busy || judge.unanswered}
        onChange={(event) => setReason(event.target.value)}
      />
      <FormActions
        submit={
          judge.unanswered
            ? t('components.murcottTasks.write.retry', 'Retry')
            : t('components.murcottTasks.candidate.returnRound', 'Return round {{n}}', {
                n: card.gen
              })
        }
        disabled={!judge.unanswered && !reason.trim()}
        busy={judge.busy}
        onCancel={onDone}
      >
        <TaskWriteProblem write={judge} />
      </FormActions>
    </form>
  )
}

export function CounterexampleForm({
  task,
  card,
  onDone,
  initial
}: CandidateFormProps & { initial?: { path: string; line: number } }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [text, setText] = useState('')
  const [path, setPath] = useState(initial?.path ?? '')
  const [line, setLine] = useState(initial ? String(initial.line) : '')
  const counter = useTaskWrite('tasks.counter', card.cand)
  const locked = counter.busy || counter.unanswered
  const file = path.trim()
  const lineNumber = line.trim() ? Number(line.trim()) : null
  const badPath = /[\r\n]/.test(file) || file.length > 512
  const badLine =
    lineNumber !== null && (!file || !Number.isSafeInteger(lineNumber) || lineNumber < 1)
  const submit = async (): Promise<void> => {
    const outcome = await counter.run({
      task,
      cand: card.cand,
      text,
      ...(file ? { path: file } : {}),
      ...(lineNumber === null ? {} : { line: lineNumber })
    })
    if (outcome.ok) {
      onDone()
    }
  }
  return (
    <form
      className={FORM_CLASS}
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <Label htmlFor={`${id}-text`} variant="settings">
        {t('components.murcottTasks.counter.text', 'What does not hold')}
      </Label>
      <Textarea
        id={`${id}-text`}
        autoFocus
        value={text}
        disabled={locked}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex min-w-0 gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label htmlFor={`${id}-path`} variant="settings">
            {t('components.murcottTasks.counter.path', 'File (optional)')}
          </Label>
          <Input
            id={`${id}-path`}
            variant="code"
            value={path}
            disabled={locked}
            aria-invalid={badPath || undefined}
            onChange={(event) => setPath(event.target.value)}
          />
        </div>
        <div className="flex w-28 flex-col gap-1.5">
          <Label htmlFor={`${id}-line`} variant="settings">
            {t('components.murcottTasks.counter.line', 'Line (optional)')}
          </Label>
          <Input
            id={`${id}-line`}
            variant="code"
            inputMode="numeric"
            value={line}
            disabled={locked}
            aria-invalid={badLine || undefined}
            onChange={(event) => setLine(event.target.value)}
          />
        </div>
      </div>
      {badPath || badLine ? (
        <p role="alert" className="text-xs text-destructive">
          {badPath
            ? t(
                'components.murcottTasks.counter.badPath',
                'Use one line of up to 512 characters for the path.'
              )
            : t(
                'components.murcottTasks.counter.badLine',
                'A line is a whole number from 1, and needs a file.'
              )}
        </p>
      ) : null}
      <FormActions
        submit={
          counter.unanswered
            ? t('components.murcottTasks.write.retry', 'Retry')
            : t('components.murcottTasks.counter.add', 'Add counterexample')
        }
        disabled={!counter.unanswered && (!text.trim() || badPath || badLine)}
        busy={counter.busy}
        onCancel={onDone}
      >
        <TaskWriteProblem write={counter} />
      </FormActions>
    </form>
  )
}

export function ReviewForm({
  task,
  card,
  offers,
  onDone
}: CandidateFormProps & { offers: readonly SeatOffer[] }): React.JSX.Element {
  const t = useTranslate()
  const { state } = useTaskLineContext()
  const seats = state.seats.filter((seat) => offers.some((offer) => offer.seat === seat.id))
  const [picked, setPicked] = useState('')
  const seat = seats.some((entry) => entry.id === picked) ? picked : (seats[0]?.id ?? '')
  const review = useTaskWrite('tasks.dispatch', `review ${card.cand}`)
  const submit = async (): Promise<void> => {
    const outcome = await review.run({
      task,
      seat,
      role: 'review',
      target: card.cand,
      start: true
    })
    if (outcome.ok) {
      onDone()
    }
  }
  return (
    <form
      className={FORM_CLASS}
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <p className="text-xs text-muted-foreground">
        {t(
          'components.murcottTasks.review.explain',
          'The reviewer reads this candidate and can’t change it. The verdict stays yours.'
        )}
      </p>
      <SeatSelect
        label={t('components.murcottTasks.review.seat', 'Reviewer')}
        seats={seats}
        value={seat}
        disabled={review.busy || review.unanswered}
        onChange={setPicked}
      />
      <FormActions
        submit={
          review.unanswered
            ? t('components.murcottTasks.write.retry', 'Retry')
            : t('components.murcottTasks.review.start', 'Start review')
        }
        disabled={!review.unanswered && !seat}
        busy={review.busy}
        onCancel={onDone}
      >
        <TaskWriteProblem write={review} />
      </FormActions>
    </form>
  )
}
