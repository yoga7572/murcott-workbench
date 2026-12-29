import { useLayoutEffect, useSyncExternalStore } from 'react'

// An explicit first launch binds a seat and then receives SessionStart. Both
// change the write fence. The header and the draft live in different trees.
// Count visible owners, so removing one pane never releases another's hold.
const starts = new Map<string, number>()
const listeners = new Set<() => void>()

function subscribe(notify: () => void): () => void {
  listeners.add(notify)
  return () => {
    listeners.delete(notify)
  }
}

function change(session: string, by: 1 | -1): void {
  const value = (starts.get(session) ?? 0) + by
  if (value) {
    starts.set(session, value)
  } else {
    starts.delete(session)
  }
  for (const notify of listeners) {
    notify()
  }
}

export function useHoldLocalHomeStart(session: string | null | undefined): void {
  useLayoutEffect(() => {
    if (!session) {
      return
    }
    change(session, 1)
    return () => change(session, -1)
  }, [session])
}

export function useLocalHomeStarting(session: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => starts.has(session),
    () => false
  )
}
