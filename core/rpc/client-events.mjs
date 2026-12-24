// What the host tells every open page: "rooms changed", "worktrees changed", a terminal rang its bell.
// The page asks for it once, with runtime.clientEvents.subscribe, and re-reads whatever an event names.
import { randomUUID } from 'node:crypto'

export function createClientEvents({ snapshot = () => ({}) } = {}) {
  const listeners = new Set()
  return {
    // Never throws: a page that went away must not fail the change that was being announced.
    emit(event) {
      if (!event || typeof event.type !== 'string') throw new TypeError('event needs a type')
      for (const listener of [...listeners]) {
        try { listener(event) } catch { listeners.delete(listener) }
      }
    },
    register(host) {
      host.stream('runtime.clientEvents.subscribe', (_params, _ctx, out) => {
        out.result({
          type: 'ready', subscriptionId: 'runtime-client-events-' + randomUUID(),
          snapshot: { sshStates: [], botQueueFollowUps: false, nativeChatQueueFollowUps: false,
            nativeChatCiResultLines: true, ...snapshot() }
        })
        const listener = event => out.result(event)
        listeners.add(listener)
        return () => listeners.delete(listener)
      })
      return host
    },
    get listeners() { return listeners.size }
  }
}
