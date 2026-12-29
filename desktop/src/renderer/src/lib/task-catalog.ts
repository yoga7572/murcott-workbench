// One project's task line, read from its host. Nothing here polls: it is read again when the host
// says it changed, when the host is reached again, and after what the person does.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  CandidateDiff,
  TaskDetail,
  TaskLineState,
  TaskWriteMethod,
  TaskWrites
} from '@/components/murcott-tasks/task-contract'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { createNonSecureContextUuid } from '../../../shared/identifiers/non-secure-context-uuid'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { onTasksChanged } from './tasks-changed-window-event'

export const TASKS_CAPABILITY = 'tasks.v1'
const READ_TIMEOUT_MS = 30_000
// Handing work over makes a working copy and starts a CLI before the host answers.
const WRITE_TIMEOUT_MS = 90_000

export type TaskProjectRef = { environmentId: string; projectId: string }

function call<TResult>(
  ref: TaskProjectRef,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number
): Promise<TResult> {
  return callRuntimeRpc<TResult>(
    { kind: 'environment', environmentId: ref.environmentId },
    method,
    { project: ref.projectId, ...params },
    { timeoutMs }
  )
}

export const readTaskLine = (ref: TaskProjectRef): Promise<TaskLineState> =>
  call(ref, 'tasks.state', {}, READ_TIMEOUT_MS)

export const readTask = (ref: TaskProjectRef, task: string): Promise<TaskDetail> =>
  call(ref, 'tasks.get', { task }, READ_TIMEOUT_MS)

export type TaskTerminalTarget = { worktree: string; tabId: string; leafId: string }
export type TaskTerminalTail = { state: string; at: string; truncated: boolean; lines: string[] }

export const canAskAside = (project: TaskProjectRef, task: string, ref: string): Promise<boolean> =>
  call(project, 'tasks.canAskAside', { task, ref }, READ_TIMEOUT_MS)

export function openTaskTerminal(
  project: TaskProjectRef,
  target: { task: string; ref: string; aside?: true } | { task: string; cand: string }
): Promise<TaskTerminalTarget | null> {
  if ('ref' in target && target.aside) {
    return call(project, 'tasks.openAside', { task: target.task, ref: target.ref }, READ_TIMEOUT_MS)
  }
  return call(
    project,
    'ref' in target ? 'tasks.openTerminal' : 'tasks.openPreview',
    target,
    READ_TIMEOUT_MS
  )
}

export const readTerminalTail = (
  project: TaskProjectRef,
  task: string,
  ref: string
): Promise<TaskTerminalTail> => call(project, 'tasks.terminal', { task, ref }, READ_TIMEOUT_MS)

export const readCandidateDiff = (
  ref: TaskProjectRef,
  task: string,
  cand: string
): Promise<CandidateDiff> => call(ref, 'tasks.candidateDiff', { task, cand }, READ_TIMEOUT_MS)

export const newTaskWriteId = (): string => createNonSecureContextUuid()

/** `id` names the request: sent again with the same id, the host does it once. */
export function sendTaskWrite<M extends TaskWriteMethod>(
  ref: TaskProjectRef,
  method: M,
  id: string,
  body: TaskWrites[M]['body']
): Promise<TaskWrites[M]['result']> {
  // The host takes no id for settings: writing the same ones twice changes nothing.
  const named = method === 'tasks.settings' ? body : { ...body, id }
  return call(ref, method, named, WRITE_TIMEOUT_MS)
}

export type TaskLineSnapshot = {
  /** `unsupported`: this host has no task line. `failed`: the last read did, and `state` is older. */
  status: 'loading' | 'unsupported' | 'ready' | 'failed'
  state: TaskLineState | null
  details: ReadonlyMap<string, TaskDetail>
  error: unknown
}

const EMPTY: TaskLineSnapshot = { status: 'loading', state: null, details: new Map(), error: null }

function needsReading(
  task: TaskLineState['tasks'][number],
  known: TaskDetail | undefined,
  selected: string | null
): boolean {
  return (
    !known ||
    task.id === selected ||
    task.stage !== 'accepted' ||
    known.task.stage !== task.stage ||
    known.task.needsMe !== task.needsMe
  )
}

/** Reads one project. Calls made while a read is under way share one more read after it. */
export function createTaskLineReader(
  ref: TaskProjectRef,
  publish: (snapshot: TaskLineSnapshot) => void,
  selectedTask: () => string | null
): { reload: () => Promise<void>; close: () => void } {
  let current = EMPTY
  let running: Promise<void> | null = null
  let again = false
  let closed = false

  const show = (next: TaskLineSnapshot): void => {
    current = next
    if (!closed) {
      publish(next)
    }
  }

  async function readDetails(state: TaskLineState): Promise<void> {
    const selected = selectedTask()
    const due = state.tasks.filter((task) =>
      needsReading(task, current.details.get(task.id), selected)
    )
    const land = async (id: string): Promise<void> => {
      const detail = await readTask(ref, id)
      show({ ...current, details: new Map(current.details).set(id, detail) })
    }
    const first = due.find((task) => task.id === selected)
    if (first) {
      await land(first.id)
    }
    const rest = await Promise.allSettled(
      due.filter((task) => task !== first).map((task) => land(task.id))
    )
    const failed = rest.find((result) => result.status === 'rejected')
    if (failed) {
      throw failed.reason
    }
  }

  async function readOnce(): Promise<void> {
    try {
      if (!(await runtimeEnvironmentSupportsCapability(ref.environmentId, TASKS_CAPABILITY))) {
        show({ ...EMPTY, status: 'unsupported' })
        return
      }
      const state = await readTaskLine(ref)
      show({ ...current, status: 'ready', state, error: null })
      await readDetails(state)
    } catch (error) {
      show({ ...current, status: 'failed', error })
    }
  }

  async function readUntilSettled(): Promise<void> {
    do {
      again = false
      await readOnce()
    } while (again && !closed)
  }

  return {
    reload: () => {
      if (running) {
        again = true
        return running
      }
      running = readUntilSettled().finally(() => {
        running = null
      })
      return running
    },
    close: () => {
      closed = true
    }
  }
}

export type TaskLine = TaskLineSnapshot & { reload: () => Promise<void> }

export function useTaskLine(
  environmentId: string,
  projectId: string,
  selected: string | null
): TaskLine {
  const ref = useMemo(() => ({ environmentId, projectId }), [environmentId, projectId])
  const [held, setHeld] = useState<{ ref: TaskProjectRef; snapshot: TaskLineSnapshot } | null>(null)
  const reader = useRef<ReturnType<typeof createTaskLineReader> | null>(null)
  const selectedRef = useRef(selected)
  useEffect(() => {
    selectedRef.current = selected
  }, [selected])

  useEffect(() => {
    const own = createTaskLineReader(
      ref,
      (snapshot) => setHeld({ ref, snapshot }),
      () => selectedRef.current
    )
    const reload = (): void => void own.reload()
    reader.current = own
    reload()
    const stopChanges = onTasksChanged(
      reload,
      toRuntimeExecutionHostId(ref.environmentId),
      ref.projectId
    )
    const stopContact = subscribeRuntimeHostContactRegained(ref.environmentId, reload)
    return () => {
      stopChanges()
      stopContact()
      own.close()
    }
  }, [ref])

  const reload = useCallback(() => reader.current?.reload() ?? Promise.resolve(), [])
  const snapshot = held?.ref === ref ? held.snapshot : EMPTY
  return useMemo(() => ({ ...snapshot, reload }), [snapshot, reload])
}
