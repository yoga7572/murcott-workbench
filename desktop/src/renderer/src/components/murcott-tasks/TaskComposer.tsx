import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskDetail } from './task-contract'
import { useSeatName } from './task-line-context'
import { TaskWriteProblem } from './TaskWriteProblem'
import { useTaskWrite } from './use-task-write'
import { SideQuestion } from './SideQuestion'
import { lastDispatch } from './task-groups'

/** Main additions can be delivered. Notes stay here. A /btw draft never becomes a task message. */
export function TaskComposer({ detail }: { detail: TaskDetail }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const seatName = useSeatName()
  const [text, setText] = useState('')
  const [question, setQuestion] = useState('')
  const [draftRef, setDraftRef] = useState('')
  const [asking, setAsking] = useState<{ ref: string; round: number } | null>(null)
  const dev = lastDispatch(detail.cards, 'dev')
  const claude =
    dev?.seat === 'claude' && !dev.earlier && ['sent', 'ended', 'received'].includes(dev.stage)
      ? dev
      : null
  const task = detail.task.id
  const main = useTaskWrite('tasks.say', `${task} main`)
  const aside = useTaskWrite('tasks.say', `${task} aside`)
  const listener = detail.composer.at.find((offer) => offer.does === 'say')?.seat
  const busy = main.busy || aside.busy
  const empty = !text.trim()
  const send = async (mode: 'main' | 'aside'): Promise<void> => {
    const outcome = await (mode === 'main' ? main : aside).run({
      task,
      text: text.trim(),
      mode,
      ...(mode === 'main' && listener ? { to: listener } : {})
    })
    if (outcome.ok) {
      setText('')
    }
  }
  const retry = t('components.murcottTasks.write.retry', 'Retry')
  if (asking) {
    return (
      <SideQuestion
        task={task}
        target={asking}
        current={claude?.id === asking.ref}
        draft={question}
        setDraft={setQuestion}
        onBack={() => setAsking(null)}
      />
    )
  }
  return (
    <form className="flex min-w-0 flex-col gap-2" onSubmit={(event) => event.preventDefault()}>
      <Textarea
        aria-label={t('components.murcottTasks.composer.label', 'Write about this task')}
        placeholder={t('components.murcottTasks.composer.label', 'Write about this task')}
        value={text}
        disabled={busy || main.unanswered || aside.unanswered}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
        <span className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            aria-describedby={`${id}-main`}
            disabled={busy || aside.unanswered || (empty && !main.unanswered)}
            onClick={() => void send('main')}
          >
            {main.unanswered ? retry : t('components.murcottTasks.composer.main', 'Add')}
          </Button>
          <span id={`${id}-main`} className="text-xs text-muted-foreground">
            {t('components.murcottTasks.composer.mainHelp', 'Changes what this task is to do')}
          </span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy || main.unanswered || aside.unanswered || !claude}
          onClick={() => {
            if (!claude) {
              return
            }
            if (text || draftRef !== claude.id) {
              setQuestion(text)
              setText('')
            }
            setDraftRef(claude.id)
            setAsking({ ref: claude.id, round: claude.gen })
          }}
        >
          {t('components.murcottTasks.btw.ask', 'Ask aside · /btw')}
        </Button>
        <span className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            aria-describedby={`${id}-aside`}
            disabled={busy || main.unanswered || (empty && !aside.unanswered)}
            onClick={() => void send('aside')}
          >
            {aside.unanswered
              ? retry
              : t('components.murcottTasks.composer.aside', 'Save side note')}
          </Button>
          <span id={`${id}-aside`} className="text-xs text-muted-foreground">
            {t(
              'components.murcottTasks.composer.asideHelp',
              'Only saved here. No message is sent to the seat.'
            )}
          </span>
        </span>
      </div>
      <p className="text-xs text-muted-foreground">
        {listener
          ? t('components.murcottTasks.composer.goesTo', 'What you add goes to {{seat}}.', {
              seat: seatName(listener)
            })
          : t(
              'components.murcottTasks.composer.onlyKept',
              'No seat is listening now. What you add is only kept in the task.'
            )}
      </p>
      {!claude ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.murcottTasks.btw.requiresClaude',
            'A side question needs an active Claude Code round.'
          )}
        </p>
      ) : null}
      <TaskWriteProblem write={main} />
      <TaskWriteProblem write={aside} />
    </form>
  )
}
