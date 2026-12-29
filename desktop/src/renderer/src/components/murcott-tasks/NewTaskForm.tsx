import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { SeatSelect, usableSeats } from './SeatSelect'
import { useTaskLineContext } from './task-line-context'
import { TaskWriteProblem } from './TaskWriteProblem'
import { useTaskWrite } from './use-task-write'

export function NewTaskForm({
  onCreated,
  onCancel
}: {
  onCreated: (task: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { state } = useTaskLineContext()
  const [text, setText] = useState('')
  const [acceptance, setAcceptance] = useState('')
  const [limits, setLimits] = useState('')
  const [picked, setPicked] = useState('')
  const seats = usableSeats(state)
  const seat = seats.some((entry) => entry.id === picked) ? picked : (seats[0]?.id ?? '')
  const start = useTaskWrite('tasks.start', 'new')
  const locked = start.busy || start.unanswered
  const submit = async (): Promise<void> => {
    const outcome = await start.run({
      text,
      seat,
      ...(acceptance.trim() ? { acceptance } : {}),
      ...(limits.trim() ? { limits } : {})
    })
    if (outcome.ok) {
      onCreated(outcome.result.task)
    }
  }
  return (
    <form
      aria-label={t('components.murcottTasks.new.title', 'New task')}
      className="flex w-full max-w-2xl min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-text`}>
          {t('components.murcottTasks.new.request', 'What should be done')}
        </Label>
        <Textarea
          id={`${id}-text`}
          autoFocus
          value={text}
          disabled={locked}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-acceptance`}>
          {t('components.murcottTasks.new.acceptance', 'Acceptance criteria (optional)')}
        </Label>
        <Textarea
          id={`${id}-acceptance`}
          value={acceptance}
          disabled={locked}
          onChange={(event) => setAcceptance(event.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${id}-limits`}>
          {t('components.murcottTasks.new.limits', 'What must stay unchanged (optional)')}
        </Label>
        <Textarea
          id={`${id}-limits`}
          value={limits}
          disabled={locked}
          onChange={(event) => setLimits(event.target.value)}
        />
      </div>
      <div className="flex flex-col items-start gap-1.5">
        <Label>{t('components.murcottTasks.new.seat', 'Given to')}</Label>
        <SeatSelect
          label={t('components.murcottTasks.new.seat', 'Given to')}
          seats={seats}
          value={seat}
          disabled={locked}
          onChange={setPicked}
        />
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={start.busy || (!start.unanswered && (!text.trim() || !seat))}
        >
          {start.unanswered
            ? t('components.murcottTasks.write.retry', 'Retry')
            : t('components.murcottTasks.new.start', 'Start task')}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={start.busy} onClick={onCancel}>
          {t('components.murcottTasks.cancel', 'Cancel')}
        </Button>
        <TaskWriteProblem write={start} />
      </div>
    </form>
  )
}
