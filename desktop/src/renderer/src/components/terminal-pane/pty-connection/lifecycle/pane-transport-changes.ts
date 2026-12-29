// The saved terminal layout can be ready before its transport. Keep this
// signal local to a mounted pane. Only the live transport can supply its ID.
const listeners = new WeakMap<HTMLElement, Set<() => void>>()

export function subscribePaneTransport(container: HTMLElement, notify: () => void): () => void {
  const group = listeners.get(container) ?? new Set<() => void>()
  group.add(notify)
  listeners.set(container, group)
  return () => {
    group.delete(notify)
    if (!group.size && listeners.get(container) === group) {
      listeners.delete(container)
    }
  }
}

export function notifyPaneTransport(container: HTMLElement): void {
  listeners.get(container)?.forEach((notify) => notify())
}
