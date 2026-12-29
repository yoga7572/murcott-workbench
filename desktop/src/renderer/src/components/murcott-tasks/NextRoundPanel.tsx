import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { SeatSelect, usableSeats } from './SeatSelect'
import type { TaskDetail } from './task-contract'
import { lastDispatch } from './task-groups'
import { useTaskLineContext } from './task-line-context'
import { TaskWriteProblem } from './TaskWriteProblem'
import { useTaskWrite } from './use-task-write'

/** Whether the host would take a new round now: nobody holds the task and it is not accepted. */
export const canStartRound = (detail: TaskDetail): boolean =>
  detail.task.stage !== 'accepted' && detail.composer.at.some((offer) => offer.does === 'dev')

/** Hands the task to a seat for its next round; the host does not start one by itself. */
export function NextRoundPanel({ detail }: { detail: TaskDetail }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { state } = useTaskLineContext()
  const [picked, setPicked] = useState('')
  const [text, setText] = useState('')
  const offers = detail.composer.at.filter((offer) => offer.does === 'dev')
  const seats = usableSeats(state).filter((seat) => offers.some((offer) => offer.seat === seat.id))
  const previous = lastDispatch(detail.cards, 'dev')
  const pending = previous?.stage === 'pending' ? previous : null
  const round = offers[0]?.gen ?? 1
  const wanted = picked || previous?.seat
  const seat = (seats.find((entry) => entry.id === wanted) ?? seats[0])?.id ?? ''
  const next = useTaskWrite('tasks.dispatch', `dev ${detail.task.id}`)
  const locked = next.busy || next.unanswered
  return (
    <form
      aria-label={t('components.murcottTasks.next.title', 'Next round')}
      className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3"
      onSubmit={(event) => {
        event.preventDefault()
        void next.run({
          task: detail.task.id,
          seat,
          role: 'dev',
          start: true,
          ...(text.trim() ? { text: text.trim() } : {})
        })
      }}
    >
      <h3 className="text-sm font-medium">
        {pending
          ? t('components.murcottTasks.next.replaceHeading', 'Start a different round instead')
          : t('components.murcottTasks.next.heading', 'Round {{n}} has not been given to a seat', {
              n: round
            })}
      </h3>
      {pending ? (
        <p className="text-xs text-status-warning-text">
          {t(
            'components.murcottTasks.next.replaceHelp',
            'Use “Start round {{pending}}” above to keep that round. Starting round {{n}} here will replace it.',
            { pending: pending.gen, n: round }
          )}
        </p>
      ) : null}
      <Label htmlFor={id} variant="settings">
        {t('components.murcottTasks.next.text', 'What this round should do (optional)')}
      </Label>
      <Textarea
        id={id}
        value={text}
        disabled={locked}
        aria-describedby={`${id}-help`}
        onChange={(event) => setText(event.target.value)}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t(
          'components.murcottTasks.next.help',
          'Left empty, the seat gets the original request. Your reason for the return and unresolved counterexamples go along either way.'
        )}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SeatSelect
          label={t('components.murcottTasks.new.seat', 'Given to')}
          seats={seats}
          value={seat}
          disabled={locked}
          onChange={setPicked}
        />
        <Button
          type="submit"
          size="sm"
          variant={pending ? 'outline' : 'default'}
          disabled={next.busy || (!next.unanswered && !seat)}
        >
          {next.unanswered
            ? t('components.murcottTasks.write.retry', 'Retry')
            : pending
              ? t('components.murcottTasks.next.replace', 'Replace with round {{n}}', { n: round })
              : t('components.murcottTasks.next.start', 'Start this round')}
        </Button>
        <TaskWriteProblem write={next} />
      </div>
    </form>
  )
}
