import { useId, useState } from 'react'
import { CircleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskGap } from './task-contract'
import { useTaskLineContext } from './task-line-context'
import { taskProblemText } from './task-refusal-copy'
import { TaskWriteProblem } from './TaskWriteProblem'
import { useTaskWrite } from './use-task-write'

const MAX_CHECKS = 64

export function CheckCommandsForm({ onClose }: { onClose?: () => void }): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const { state } = useTaskLineContext()
  const [text, setText] = useState(() => state.project.checks.commands.join('\n'))
  const save = useTaskWrite('tasks.settings', 'checks')
  const checks = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const tooMany = checks.length > MAX_CHECKS
  return (
    <form
      className="flex min-w-0 flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        void save.run({ checks }).then((result) => {
          if (result.ok) {
            onClose?.()
          }
        })
      }}
    >
      <Label htmlFor={id} variant="settings">
        {t('components.murcottTasks.setup.commands', 'Check commands, one per line')}
      </Label>
      <Textarea
        id={id}
        value={text}
        disabled={save.busy || save.unanswered}
        aria-describedby={`${id}-help`}
        onChange={(event) => setText(event.target.value)}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">
        {t(
          'components.murcottTasks.setup.commandsHelp',
          'These commands run under your account, on a copy of the candidate’s commit.'
        )}
        {onClose
          ? ` ${t('components.murcottTasks.setup.future', 'Changes apply only to new dispatches.')}`
          : null}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button
          type="submit"
          size="sm"
          disabled={save.busy || (!save.unanswered && (checks.length === 0 || tooMany))}
        >
          {save.unanswered
            ? t('components.murcottTasks.write.retry', 'Retry')
            : t('components.murcottTasks.setup.save', 'Save check commands')}
        </Button>
        {onClose ? (
          <Button type="button" size="sm" variant="ghost" disabled={save.busy} onClick={onClose}>
            {t('components.murcottTasks.cancel', 'Cancel')}
          </Button>
        ) : null}
        {tooMany ? (
          <p role="alert" className="text-xs text-destructive">
            {t('components.murcottTasks.setup.tooMany', 'At most {{max}} commands.', {
              max: MAX_CHECKS
            })}
          </p>
        ) : null}
        <TaskWriteProblem write={save} />
      </div>
    </form>
  )
}

function SetupItem({ gap }: { gap: TaskGap }): React.JSX.Element {
  const t = useTranslate()
  const noChecks = gap.code === 'no_checks'
  const text = noChecks
    ? t(
        'components.murcottTasks.setup.noChecks',
        'This project has no check commands. The host runs them on every candidate, so set them before the first task.'
      )
    : (taskProblemText(t, gap.code, gap) ?? gap.message ?? gap.code)
  return (
    <li data-setup={gap.code} className="flex min-w-0 gap-2.5 rounded-md border border-border p-3">
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-status-warning-text" />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <p className="text-sm wrap-anywhere">{text}</p>
        {noChecks ? <CheckCommandsForm /> : null}
      </div>
    </li>
  )
}

/** What the project still lacks for tasks, each with what to do about it. */
export function ProjectSetupNotices(): React.JSX.Element | null {
  const t = useTranslate()
  const { state } = useTaskLineContext()
  if (state.setup.length === 0) {
    return null
  }
  return (
    <ul
      aria-label={t('components.murcottTasks.setup.title', 'Before you start')}
      className="scrollbar-sleek flex max-h-80 flex-col gap-2 overflow-y-auto"
    >
      {state.setup.map((gap) => (
        <SetupItem key={JSON.stringify(gap)} gap={gap} />
      ))}
    </ul>
  )
}
