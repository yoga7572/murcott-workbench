import { useLayoutEffect, useReducer } from 'react'

// The local host does not offer the optional status feed. Only invalidate
// visible observers for this conversation. The seat RPC is still authoritative.
const listeners = new Set<(sessionId: string) => void>()

export function invalidateHomeReport(sessionId: string): void {
  for (const listener of listeners) {
    listener(sessionId)
  }
}

export function useHomeReportRevision(sessionId: string | undefined | null): number {
  const [revision, refresh] = useReducer((previous: number) => previous + 1, 0)
  useLayoutEffect(() => {
    if (!sessionId) {
      return
    }
    const listener = (changed: string) => {
      if (changed === sessionId) {
        refresh()
      }
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [sessionId])
  return revision
}
