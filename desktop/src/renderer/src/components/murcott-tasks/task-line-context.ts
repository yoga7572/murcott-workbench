import { createContext, useContext } from 'react'
import type { TaskProjectRef } from '@/lib/task-catalog'
import type { TaskLineState } from './task-contract'

export type TaskLineContextValue = {
  project: TaskProjectRef
  state: TaskLineState
  /** Resolves once the page shows what the host says now. */
  reload: () => Promise<void>
}

export const TaskLineContext = createContext<TaskLineContextValue | null>(null)

export function useTaskLineContext(): TaskLineContextValue {
  const value = useContext(TaskLineContext)
  if (!value) {
    throw new Error('useTaskLineContext is only for parts of the task line page')
  }
  return value
}

export function useSeatName(): (seat: string) => string {
  const { state } = useTaskLineContext()
  return (seat) => state.seats.find((entry) => entry.id === seat)?.name ?? seat
}
