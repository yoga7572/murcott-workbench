// What the host's `tasks.*` methods take and answer. A fact the host has not established is null.

export type TaskStage = 'todo' | 'working' | 'deciding' | 'returned' | 'accepted'
export type TaskGap = { code: string; message?: string } & Record<string, unknown>
export type TaskSeat = { id: string; name: string; vendor: string; state: string }
export type TaskSummary = { id: string; title: string; stage: TaskStage; needsMe: boolean }
export type TaskQueueItem = {
  task: string | null
  ref: string | null
  kind: string
  text: string | null
}

export type TaskLineState = {
  available: boolean
  project: { id: string; name: string; checks: { commands: string[]; auto: boolean } }
  setup: TaskGap[]
  recycle: { days: number }
  seats: TaskSeat[]
  tasks: TaskSummary[]
  queues: { decide: TaskQueueItem[]; anomalies: TaskQueueItem[]; review: TaskQueueItem[] }
}

type CardBase = { id: string; at: string | null; by: string }
export type MessageCard = CardBase & {
  type: 'message'
  text: string
  to: string | null
  mode: 'main' | 'aside'
  delivery: 'queued' | 'sent' | 'unknown' | 'none' | null
  dispatch: string | null
}
type Ruling = {
  current: boolean
  replaces: string | null
  scope?: 'task' | 'candidate'
  limits?: string | null
  locations?: { ref: string; cand: string; path: string; line: number | null }[]
}
export type RuleCard = CardBase & Ruling & { type: 'rule'; rev: number; text: string }
export type DispatchCard = CardBase & {
  type: 'dispatch'
  seat: string
  model?: string | null
  role: 'dev' | 'review'
  gen: number
  target: string | null
  earlier: boolean
  stage: string
  fault: string | null
  actions: string[]
  waiting: 'answer' | 'stopped' | null
  checks: string[]
}
type CheckoutAtFinish =
  | 'matches'
  | 'not_head'
  | 'dirty'
  | 'unreadable'
  | 'commit_missing'
  | 'released'
  | null
export type CandidateChecks = {
  state:
    | 'none'
    | 'undeclared'
    | 'queued'
    | 'running'
    | 'passed'
    | 'failed'
    | 'skipped'
    | 'interrupted'
  checkoutAtFinish?: CheckoutAtFinish
  done: number
  ref: string | null
  commands: string[]
}
export type CandidateCard = CardBase & {
  type: 'candidate'
  cand: string
  gen: number
  dispatch: string
  base: string | null
  seat: string
  files: number | null
  adds: number | null
  dels: number | null
  dirty: boolean | null
  note: string
  receipt: { work: 'DONE' | 'BLOCKED'; text: string } | null
  checks: CandidateChecks
  counters: string[]
  verdict: 'PASS' | 'FAIL' | null
  judged: string | null
  actions: string[]
}
export type CheckResult = {
  command: string
  exit: number | null
  signal: string | null
  timeout: boolean
  ms: number
  tail: string
  bytes: number
  sha256: string
}
export type CheckCard = CardBase & {
  type: 'check'
  cand: string
  seat: string
  state: 'passed' | 'failed' | 'skipped'
  checkoutAtFinish?: CheckoutAtFinish
  reason: string | null
  results: CheckResult[]
  stale: 'replaced' | 'rerun' | null
}
export type ReceiptCard = CardBase & {
  type: 'receipt'
  seat: string
  work: 'DONE' | 'BLOCKED'
  text: string
}
export type CounterCard = CardBase & {
  type: 'counter'
  cand: string
  text: string
  path: string | null
  line: number | null
  open: boolean
  resolution?: { id: string; cand: string; text: string; at: string | null } | null
}
export type QuestionCard = CardBase & { type: 'question'; text: string; open: boolean }
export type JudgeCard = CardBase &
  Ruling & {
    type: 'judge'
    version: number
    check: string | null
    cand: string
    verdict: 'PASS' | 'FAIL'
    text: string
  }
export type TaskCard =
  | MessageCard
  | RuleCard
  | DispatchCard
  | CandidateCard
  | CheckCard
  | ReceiptCard
  | CounterCard
  | QuestionCard
  | JudgeCard

/** What handing this task to a seat would do now; `does` is null while the seat can't be asked. */
export type SeatOffer = {
  seat: string
  does: 'dev' | 'review' | 'say' | null
  gen: number
  target: string | null
  by: string | null
  why: string | null
}

export type TaskDetail = {
  task: { id: string; title: string; acceptance: string | null; stage: TaskStage; needsMe: boolean }
  composer: { to: string[]; modes: string[]; at: SeatOffer[] }
  cards: TaskCard[]
}

export type CandidateFile = {
  path: string
  status: string
  adds: number | null
  dels: number | null
}
export type CandidateDiff = {
  base: string
  cand: string
  truncated: boolean
  files: (CandidateFile & {
    binary: boolean
    hunks: {
      header: string
      lines: { k: '+' | '-' | ' '; o: number | null; n: number | null; t: string }[]
    }[]
  })[]
}

/** Every write but the settings carries an `id`; the host answers a repeated id with its first result. */
export type TaskWrites = {
  'tasks.start': {
    body: { text: string; seat: string; title?: string; acceptance?: string; limits?: string }
    result: { task: string; dispatch: string }
  }
  'tasks.say': {
    body: { task: string; text: string; to?: string; mode: 'main' | 'aside' }
    result: { task: string }
  }
  'tasks.dispatch': {
    body: {
      task: string
      seat: string
      role: 'dev' | 'review'
      target?: string
      start?: boolean
      text?: string
    }
    result: { dispatch: string }
  }
  'tasks.counter': {
    body: { task: string; cand: string; text: string; path?: string; line?: number }
    result: { task: string }
  }
  'tasks.resolveCounter': {
    body: { task: string; cand: string; ref: string; text: string; judged: string | null }
    result: { task: string }
  }
  'tasks.judge': {
    body: {
      task: string
      cand: string
      verdict: 'PASS' | 'FAIL'
      text?: string
      /** The unresolved counterexamples, and the last verdict, that were on the screen. */
      seen: string[]
      judged: string | null
      check?: string | null
    }
    result: { task: string; unsigned: boolean }
  }
  'tasks.check': { body: { task: string; cand: string }; result: { task: string } }
  'tasks.dispatchOpen': { body: { ref: string }; result: { dispatch: string } }
  'tasks.dispatchSend': { body: { ref: string }; result: { dispatch: string } }
  'tasks.dispatchRelease': {
    body: { ref: string; ignored?: number }
    result: { dispatch: string }
  }
  'tasks.settings': {
    body: { checks?: string[]; base?: string }
    result: { checks: string[]; base: string }
  }
}
export type TaskWriteMethod = keyof TaskWrites
