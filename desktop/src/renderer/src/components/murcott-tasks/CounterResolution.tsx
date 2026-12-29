import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { CandidateCard, CounterCard } from './task-contract'
import { shortCommit } from './task-groups'
import { TaskText } from './TaskText'
import { TaskWriteProblem } from './TaskWriteProblem'
import { useTaskWrite } from './use-task-write'

/** Keep the original location and reason visible when comparing an objection with a later commit. */
export function CounterResolution({
  task,
  candidate,
  counter
}: {
  task: string
  candidate: CandidateCard
  counter: CounterCard
}): React.JSX.Element {
  const t = useTranslate()
  const input = useId()
  const [evidence, setEvidence] = useState('')
  const [editing, setEditing] = useState(false)
  const resolve = useTaskWrite('tasks.resolveCounter', `${task} ${counter.id} ${candidate.cand}`)
  const submit = async (): Promise<void> => {
    await resolve.run({
      task,
      cand: candidate.cand,
      ref: counter.id,
      judged: candidate.judged,
      text: evidence
    })
  }
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-status-warning-text">
          {t('components.murcottTasks.counter.from', 'Unresolved on {{commit}}', {
            commit: shortCommit(counter.cand)
          })}
          {counter.path ? (
            <span className="ml-2 font-mono wrap-anywhere">
              {counter.path}
              {counter.line ? `:${counter.line}` : ''}
            </span>
          ) : null}
        </span>
        {!editing ? (
          <Button size="xs" variant="outline" onClick={() => setEditing(true)}>
            {t('components.murcottTasks.counter.resolve', 'Resolve with evidence')}
          </Button>
        ) : null}
      </div>
      <TaskText text={counter.text} />
      {editing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Label htmlFor={input} variant="settings">
            {t(
              'components.murcottTasks.counter.evidence',
              'What proves this is resolved on {{commit}}?',
              { commit: shortCommit(candidate.cand) }
            )}
          </Label>
          <Textarea
            autoFocus
            id={input}
            value={evidence}
            disabled={resolve.busy || resolve.unanswered}
            onChange={(event) => setEvidence(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={resolve.busy || (!resolve.unanswered && !evidence.trim())}
            >
              {resolve.unanswered
                ? t('components.murcottTasks.write.retry', 'Retry')
                : t('components.murcottTasks.counter.confirm', 'Record resolution')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={resolve.busy}
              onClick={() => setEditing(false)}
            >
              {t('components.murcottTasks.cancel', 'Cancel')}
            </Button>
          </div>
          <TaskWriteProblem write={resolve} />
        </form>
      ) : null}
    </div>
  )
}
