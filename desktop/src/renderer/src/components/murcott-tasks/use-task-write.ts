import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { newTaskWriteId, sendTaskWrite } from '@/lib/task-catalog'
import { useTranslate } from '@/i18n/use-translate'
import type { TaskWriteMethod, TaskWrites } from './task-contract'
import { useTaskLineContext } from './task-line-context'
import { describeTaskFailure, readRefusal } from './task-refusal-copy'

type HeldWrite = { id: string; signature: string; unanswered: boolean }

// Outlives the control: a form closed after a lost answer must not send its words under a new id.
const heldWrites = new Map<string, HeldWrite>()
const listeners = new Set<() => void>()

function hold(key: string, held: HeldWrite | null): void {
  if (held) {
    heldWrites.set(key, held)
  } else {
    heldWrites.delete(key)
  }
  for (const listener of listeners) {
    listener()
  }
}

function subscribeToHeldWrites(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const resetTaskWritesForTests = (): void => heldWrites.clear()

export type TaskWriteOutcome<TResult> =
  | { ok: true; result: TResult }
  | { ok: false; error: unknown }

export type TaskWrite<M extends TaskWriteMethod> = {
  busy: boolean
  /** Why the last attempt was not done, for the place beside its button. */
  problem: string | null
  /** The answer was lost: `run` now repeats that very request, whatever the form says. */
  unanswered: boolean
  run: (body: TaskWrites[M]['body']) => Promise<TaskWriteOutcome<TaskWrites[M]['result']>>
  discard: () => void
}

/** One control's write. `control` names it within the project; a repeated request keeps its id. */
export function useTaskWrite<M extends TaskWriteMethod>(method: M, control: string): TaskWrite<M> {
  const t = useTranslate()
  const { project, reload } = useTaskLineContext()
  const key = [project.environmentId, project.projectId, method, control].join('\n')
  const [attempt, setAttempt] = useState<{ key: string; busy: boolean; error: unknown } | null>(
    null
  )
  const sending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const run = useCallback(
    async (asked: TaskWrites[M]['body']): Promise<TaskWriteOutcome<TaskWrites[M]['result']>> => {
      if (sending.current) {
        return { ok: false, error: null }
      }
      sending.current = true
      const signature = JSON.stringify(asked)
      const known = heldWrites.get(key)
      const held =
        known && (known.unanswered || known.signature === signature)
          ? known
          : { id: newTaskWriteId(), signature, unanswered: false }
      hold(key, held)
      const settle = (busy: boolean, error: unknown): void => {
        if (mounted.current) {
          setAttempt({ key, busy, error })
        }
      }
      settle(true, null)
      try {
        const body: TaskWrites[M]['body'] = JSON.parse(held.signature)
        const result = await sendTaskWrite(project, method, held.id, body)
        hold(key, null)
        // Busy until the page shows the outcome, so the old buttons can't be pressed again.
        await reload()
        settle(false, null)
        return { ok: true, result }
      } catch (error) {
        // An interrupted run cannot resume. A new click must request a fresh run.
        const refusal = readRefusal(error)
        hold(
          key,
          refusal?.code === 'id_conflict' ||
            (method === 'tasks.check' && refusal?.detail.interrupted)
            ? null
            : { ...held, unanswered: !describeTaskFailure(t, error).refused }
        )
        await reload()
        settle(false, error)
        return { ok: false, error }
      } finally {
        sending.current = false
      }
    },
    [key, method, project, reload, t]
  )

  const discard = useCallback(() => {
    hold(key, null)
    setAttempt(null)
  }, [key])

  const own = attempt?.key === key ? attempt : null
  const busy = own?.busy ?? false
  const lost = useSyncExternalStore(
    subscribeToHeldWrites,
    () => heldWrites.get(key)?.unanswered === true
  )
  const unanswered = lost && !busy
  const problem =
    own?.error || unanswered
      ? describeTaskFailure(
          t,
          own?.error ??
            new Error(t('components.murcottTasks.write.interrupted', 'the answer was lost'))
        ).text
      : null
  return { busy, problem, unanswered, run, discard }
}
