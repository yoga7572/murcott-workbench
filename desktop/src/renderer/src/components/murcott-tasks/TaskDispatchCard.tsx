import { useState } from 'react'
import { Send, SquareTerminal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { DispatchCard } from './task-contract'
import { hasSeatTerminal, useTaskTerminal } from './open-seat-terminal'
import { TaskEvent, TaskToneText, type TaskTone } from './TaskEvent'
import { useSeatName, useTaskLineContext } from './task-line-context'
import { readRefusal, taskProblemText } from './task-refusal-copy'
import { TaskWriteProblem } from './TaskWriteProblem'
import { useTaskWrite } from './use-task-write'

export function dispatchStateText(
  t: Translate,
  card: Pick<DispatchCard, 'stage' | 'fault' | 'waiting'>
): { text: string; tone: TaskTone } {
  if (card.waiting === 'answer' || card.fault === 'awaiting_answer') {
    return {
      tone: 'warn',
      text: t('components.murcottTasks.dispatch.asks', 'Is asking you something in its terminal')
    }
  }
  if (card.fault === 'not_ready') {
    return { tone: 'quiet', text: t('components.murcottTasks.dispatch.starting', 'Starting') }
  }
  if (card.fault === 'terminal_exited') {
    return {
      tone: 'bad',
      text: t('components.murcottTasks.dispatch.exited', 'Its terminal has ended')
    }
  }
  if (card.fault === 'terminal_error') {
    return {
      tone: 'bad',
      text: t('components.murcottTasks.dispatch.error', 'Its terminal has an error')
    }
  }
  if (card.fault) {
    return {
      tone: 'bad',
      text:
        taskProblemText(t, card.fault) ??
        t('components.murcottTasks.dispatch.notStarted', 'It did not start')
    }
  }
  switch (card.stage) {
    case 'pending':
      return { tone: 'warn', text: t('components.murcottTasks.dispatch.pending', 'Not started') }
    case 'opened':
      return {
        tone: 'quiet',
        text: t('components.murcottTasks.dispatch.opened', 'Its terminal is open')
      }
    case 'sent':
      return { tone: 'quiet', text: t('components.murcottTasks.dispatch.working', 'Working') }
    case 'ended':
      return {
        tone: 'warn',
        text: t('components.murcottTasks.dispatch.stopped', 'Stopped without delivering')
      }
    case 'received':
      return { tone: 'quiet', text: t('components.murcottTasks.dispatch.reported', 'Reported') }
    case 'replaced':
      return { tone: 'quiet', text: t('components.murcottTasks.dispatch.replaced', 'Replaced') }
    default:
      return {
        tone: 'warn',
        text: t('components.murcottTasks.dispatch.unknown', 'State unknown')
      }
  }
}

function ReleaseAction({ card }: { card: DispatchCard }): React.JSX.Element {
  const t = useTranslate()
  const { state } = useTaskLineContext()
  const release = useTaskWrite('tasks.dispatchRelease', card.id)
  // The host counts the files no commit holds, and refuses until that number comes back.
  const [ignored, setIgnored] = useState<number | null>(null)
  const send = async (agreed: number | null): Promise<void> => {
    const outcome = await release.run({
      ref: card.id,
      ...(agreed === null ? {} : { ignored: agreed })
    })
    const refusal = outcome.ok ? null : readRefusal(outcome.error)
    const count = refusal?.code === 'ignored_files' ? refusal.detail.n : null
    setIgnored(typeof count === 'number' ? count : null)
  }
  if (ignored === null) {
    return (
      <>
        <Button size="xs" variant="outline" disabled={release.busy} onClick={() => void send(null)}>
          {release.unanswered
            ? t('components.murcottTasks.write.retry', 'Retry')
            : t('components.murcottTasks.dispatch.release', 'Release working copy')}
        </Button>
        <TaskWriteProblem write={release} />
      </>
    )
  }
  return (
    <div
      role="group"
      aria-label={t('components.murcottTasks.dispatch.release', 'Release working copy')}
      className="flex w-full flex-col items-start gap-2 rounded-md border border-border p-2.5"
    >
      <p className="text-xs">
        {t(
          'components.murcottTasks.dispatch.releaseAsk',
          '{{n}} files in this working copy are in no commit. They move to the recycle area with it and are deleted after {{days}} days. The branch stays.',
          { n: ignored, days: state.recycle.days }
        )}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="xs"
          variant="destructive"
          disabled={release.busy}
          onClick={() => void send(ignored)}
        >
          {t('components.murcottTasks.dispatch.releaseYes', 'Release with {{n}} files', {
            n: ignored
          })}
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={release.busy}
          onClick={() => {
            release.discard()
            setIgnored(null)
          }}
        >
          {t('components.murcottTasks.cancel', 'Cancel')}
        </Button>
      </div>
      {release.unanswered ? <TaskWriteProblem write={release} /> : null}
    </div>
  )
}

function StepAction({
  card,
  method,
  label
}: {
  card: DispatchCard
  method: 'tasks.dispatchOpen' | 'tasks.dispatchSend'
  label: string
}): React.JSX.Element {
  const t = useTranslate()
  const step = useTaskWrite(method, card.id)
  return (
    <>
      <Button
        size="xs"
        variant="secondary"
        disabled={step.busy}
        onClick={() => void step.run({ ref: card.id })}
      >
        {step.unanswered ? t('components.murcottTasks.write.retry', 'Retry') : label}
      </Button>
      <TaskWriteProblem write={step} />
    </>
  )
}

function TerminalAction({ task, card }: { task: string; card: DispatchCard }): React.JSX.Element {
  const t = useTranslate()
  const { open, busy, problem, tail } = useTaskTerminal({ task, ref: card.id })
  return (
    <>
      <Button size="xs" variant="outline" disabled={busy} onClick={() => void open()}>
        <SquareTerminal />
        {t('components.murcottTasks.dispatch.terminal', 'Open terminal')}
      </Button>
      {problem ? (
        <p role="status" className="text-xs text-muted-foreground">
          {problem}
        </p>
      ) : null}
      {tail && tail.lines.length > 0 ? (
        <div className="w-full min-w-0">
          <p className="text-xs text-muted-foreground">
            {t('components.murcottTasks.dispatch.snapshot', 'Read-only snapshot · {{at}}', {
              at: tail.at
            })}
          </p>
          <pre className="scrollbar-sleek mt-1 max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap wrap-anywhere">
            {tail.truncated ? '…\n' : ''}
            {tail.lines.join('\n')}
          </pre>
        </div>
      ) : null}
    </>
  )
}

export function TaskDispatchCard({
  task,
  card,
  targetRound
}: {
  task: string
  card: DispatchCard
  /** The round a review is about. */
  targetRound: number | null
}): React.JSX.Element {
  const t = useTranslate()
  const seat = useSeatName()(card.seat)
  const state = dispatchStateText(t, card)
  const shows = (action: string): boolean => card.actions.includes(action)
  const over = card.stage === 'received' || card.stage === 'replaced'
  return (
    <TaskEvent
      card={card}
      icon={Send}
      title={
        card.role === 'review'
          ? t('components.murcottTasks.dispatch.review', '{{seat}} reviews round {{n}}', {
              seat,
              n: targetRound ?? '?'
            })
          : card.stage === 'pending'
            ? t(
                'components.murcottTasks.dispatch.pendingRound',
                'Round {{n}} is waiting to start · {{seat}}',
                { n: card.gen, seat }
              )
            : t('components.murcottTasks.dispatch.dev', 'Round {{n}} given to {{seat}}', {
                seat,
                n: card.gen
              })
      }
      side={
        <>
          <TaskToneText tone={state.tone}>{state.text}</TaskToneText>
          <TaskToneText tone="quiet">
            {card.model
              ? t('components.murcottTasks.dispatch.model', 'CLI reported {{model}} at delivery', {
                  model: card.model
                })
              : t('components.murcottTasks.dispatch.unknownModel', 'Model unknown')}
          </TaskToneText>
          {card.earlier && !over ? (
            <Badge variant="compactMuted">
              {t('components.murcottTasks.dispatch.earlier', 'Earlier round')}
            </Badge>
          ) : null}
        </>
      }
    >
      {!over && card.checks.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('components.murcottTasks.dispatch.checks', 'The host will run on its delivery:')}{' '}
          <span className="font-mono wrap-anywhere">{card.checks.join(' · ')}</span>
        </p>
      ) : null}
      {card.actions.length > 0 || hasSeatTerminal(card) ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {hasSeatTerminal(card) ? <TerminalAction task={task} card={card} /> : null}
          {shows('open') ? (
            <StepAction
              card={card}
              method="tasks.dispatchOpen"
              label={
                card.stage === 'pending' && card.role === 'dev'
                  ? t('components.murcottTasks.dispatch.openRound', 'Start round {{n}}', {
                      n: card.gen
                    })
                  : t('components.murcottTasks.dispatch.open', 'Start the seat')
              }
            />
          ) : null}
          {shows('send') ? (
            <StepAction
              card={card}
              method="tasks.dispatchSend"
              label={t('components.murcottTasks.dispatch.send', 'Send the task package')}
            />
          ) : null}
          {shows('release') ? <ReleaseAction card={card} /> : null}
        </div>
      ) : null}
    </TaskEvent>
  )
}
