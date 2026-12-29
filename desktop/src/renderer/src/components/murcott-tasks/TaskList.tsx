import { useNow } from '@/lib/window-activity/use-now'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiRelativeTime } from '@/i18n/relative-time-format'
import type { TaskStage } from './task-contract'
import { dispatchStateText } from './TaskDispatchCard'
import {
  TASK_GROUP_IDS,
  findCandidate,
  lastDispatch,
  type TaskGroupId,
  type TaskRow
} from './task-groups'
import { useSeatName } from './task-line-context'

export function taskStageText(t: Translate, stage: TaskStage): string {
  switch (stage) {
    case 'todo':
      return t('components.murcottTasks.stage.todo', 'Not given out')
    case 'working':
      return t('components.murcottTasks.stage.working', 'In progress')
    case 'deciding':
      return t('components.murcottTasks.stage.deciding', 'Waiting for your verdict')
    case 'returned':
      return t('components.murcottTasks.stage.returned', 'Returned')
    default:
      return t('components.murcottTasks.stage.accepted', 'Accepted')
  }
}

/** The one thing worth knowing about a task before opening it, or null while it is unread. */
export function taskRowSentence(
  t: Translate,
  row: TaskRow,
  seatName: (seat: string) => string
): string | null {
  const cards = row.detail?.cards ?? []
  if (row.wait?.kind === 'question') {
    return row.wait.text ?? t('components.murcottTasks.row.question', 'A question for you')
  }
  if (row.wait?.kind === 'candidate') {
    const candidate = findCandidate(cards, row.wait.ref)
    return candidate
      ? t('components.murcottTasks.row.candidate', '{{seat}} delivered round {{n}}', {
          seat: seatName(candidate.seat),
          n: candidate.gen
        })
      : t('components.murcottTasks.row.candidateUnread', 'A candidate was delivered')
  }
  const dispatch =
    cards.find((card) => card.type === 'dispatch' && card.id === row.wait?.ref) ??
    lastDispatch(cards)
  if (
    dispatch?.type === 'dispatch' &&
    (row.wait || row.task.stage === 'working' || dispatch.stage === 'pending')
  ) {
    return t('components.murcottTasks.row.dispatch', '{{seat}}: {{state}}', {
      seat: seatName(dispatch.seat),
      state: dispatchStateText(t, dispatch).text
    })
  }
  const last = cards.findLast((card) => card.type === 'judge')
  const candidate = last?.type === 'judge' ? findCandidate(cards, last.cand) : undefined
  if (last?.type === 'judge' && candidate) {
    return last.verdict === 'PASS'
      ? t('components.murcottTasks.row.passed', 'Round {{n}} passed', { n: candidate.gen })
      : t('components.murcottTasks.row.returned', 'Round {{n}}: {{why}}', {
          n: candidate.gen,
          why: last.text
        })
  }
  return null
}

function groupTitle(t: Translate, group: TaskGroupId): string {
  switch (group) {
    case 'needsYou':
      return t('components.murcottTasks.group.needsYou', 'Waiting for you')
    case 'working':
      return t('components.murcottTasks.group.working', 'In progress')
    case 'resting':
      return t('components.murcottTasks.group.resting', 'On hold')
    default:
      return t('components.murcottTasks.group.accepted', 'Accepted')
  }
}

export function TaskList({
  groups,
  selected,
  onSelect
}: {
  groups: Record<TaskGroupId, TaskRow[]>
  selected: string | null
  onSelect: (task: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const seatName = useSeatName()
  const now = useNow(60_000)
  return (
    <nav
      aria-label={t('components.murcottTasks.list', 'Tasks')}
      className="flex min-w-0 flex-col gap-4 p-2"
    >
      {TASK_GROUP_IDS.filter((group) => groups[group].length > 0).map((group) => (
        <section key={group} data-task-group={group} aria-label={groupTitle(t, group)}>
          <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
            {groupTitle(t, group)}
          </h2>
          <ul className="flex flex-col gap-0.5">
            {groups[group].map((row) => {
              const current = row.task.id === selected
              const sentence = taskRowSentence(t, row, seatName)
              return (
                <li key={row.task.id}>
                  <button
                    type="button"
                    data-current={current ? 'true' : undefined}
                    aria-current={current ? 'true' : undefined}
                    onClick={() => onSelect(row.task.id)}
                    className="flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[current=true]:bg-accent"
                  >
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm">{row.task.title}</span>
                      {row.at === null ? null : (
                        <span className="shrink-0 text-2xs text-muted-foreground">
                          {formatUiRelativeTime(Math.min(0, row.at - now), locale)}
                        </span>
                      )}
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      <span className={group === 'needsYou' ? 'text-status-warning-text' : ''}>
                        {taskStageText(t, row.task.stage)}
                      </span>
                      {sentence ? ` · ${sentence}` : null}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </nav>
  )
}
