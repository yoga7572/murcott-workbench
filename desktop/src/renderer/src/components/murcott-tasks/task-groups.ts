import type {
  CandidateCard,
  CounterCard,
  DispatchCard,
  TaskCard,
  TaskDetail,
  TaskLineState,
  TaskQueueItem,
  TaskSummary
} from './task-contract'

export type TaskGroupId = 'needsYou' | 'working' | 'resting' | 'accepted'
export const TASK_GROUP_IDS: readonly TaskGroupId[] = ['needsYou', 'working', 'resting', 'accepted']

export type TaskRow = {
  task: TaskSummary
  detail: TaskDetail | undefined
  /** When the newest card was made, or null while the task is unread. */
  at: number | null
  /** What it waits for, when the host lists it. */
  wait: TaskQueueItem | undefined
}

export const shortCommit = (commit: string): string => commit.slice(0, 7)

const hostTime = (at: string | null | undefined): number | null => {
  const ms = at ? Date.parse(at) : Number.NaN
  return Number.isNaN(ms) ? null : ms
}

export const findCandidate = (
  cards: readonly TaskCard[],
  cand: string | null
): CandidateCard | undefined =>
  cards.find((card): card is CandidateCard => card.type === 'candidate' && card.cand === cand)

/** A new candidate can still contain an earlier defect. Only an explicit resolution closes it. */
export const openCounters = (cards: readonly TaskCard[]): CounterCard[] =>
  cards.filter((card): card is CounterCard => card.type === 'counter' && card.open)

export const lastDispatch = (
  cards: readonly TaskCard[],
  role?: DispatchCard['role']
): DispatchCard | undefined =>
  cards.findLast(
    (card): card is DispatchCard =>
      card.type === 'dispatch' && card.stage !== 'replaced' && (!role || card.role === role)
  )

/** Reported, still current and not decided: the next step is the owner's. */
export const waitsForVerdict = (card: CandidateCard): boolean =>
  card.receipt !== null && card.verdict === null && card.actions.length > 0

/** Each task is in exactly one group; the newest movement comes first. */
export function groupTasks(
  state: TaskLineState,
  details: ReadonlyMap<string, TaskDetail>
): Record<TaskGroupId, TaskRow[]> {
  const groups: Record<TaskGroupId, TaskRow[]> = {
    needsYou: [],
    working: [],
    resting: [],
    accepted: []
  }
  const waits = [...state.queues.decide, ...state.queues.anomalies]
  for (const task of state.tasks) {
    const detail = details.get(task.id)
    const wait = waits.find((item) => item.task === task.id)
    const row = { task, detail, at: hostTime(detail?.cards.at(-1)?.at), wait }
    if (task.needsMe || wait) {
      groups.needsYou.push(row)
    } else if (task.stage === 'working' || task.stage === 'accepted') {
      groups[task.stage].push(row)
    } else {
      groups.resting.push(row)
    }
  }
  for (const id of TASK_GROUP_IDS) {
    groups[id].sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
  }
  return groups
}
