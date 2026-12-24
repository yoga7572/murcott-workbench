import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { WebRuntimePendingRequest } from './web-runtime-connection-frame-router'
import type { WebRuntimeTransportSubscription } from './web-runtime-subscription-contract'

/** Where the local host took an answer from. Everything but `real` is stand-in data. */
export const LOCAL_RESPONSE_SOURCES = ['demo', 'tape', 'default', 'real'] as const
export type LocalResponseSource = (typeof LOCAL_RESPONSE_SOURCES)[number]

export type LocalMethodSources = {
  readonly method: string
  readonly latest: LocalResponseSource
  /** One method can be answered from several sources, so each keeps its own count. */
  readonly counts: Readonly<Partial<Record<LocalResponseSource, number>>>
}

const NONE: readonly LocalMethodSources[] = []
const methods = new Map<string, LocalMethodSources>()
const listeners = new Set<() => void>()
let standInSeen = false
let snapshot: readonly LocalMethodSources[] | null = NONE

export function recordLocalResponse(method: string, response: RuntimeRpcResponse<unknown>): void {
  const given = (response._meta as { source?: unknown } | undefined)?.source
  const source = LOCAL_RESPONSE_SOURCES.find((known) => known === given)
  if (!source) {
    return
  }
  const counts = methods.get(method)?.counts ?? {}
  methods.set(method, {
    method,
    latest: source,
    counts: { ...counts, [source]: (counts[source] ?? 0) + 1 }
  })
  standInSeen ||= source !== 'real'
  snapshot = null
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeLocalResponseSources(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Per method, in the order first answered. Built on read, so a busy stream costs no copies. */
export function localResponseSources(): readonly LocalMethodSources[] {
  snapshot ??= [...methods.values()]
  return snapshot
}

/** True from the first answer that was not `real` until the page is loaded again. */
export function hasStandInLocalResponses(): boolean {
  return standInSeen
}

export function resetLocalResponseSourcesForTests(): void {
  methods.clear()
  standInSeen = false
  snapshot = NONE
}

const observed = new WeakSet<WebRuntimeTransportSubscription>()

/**
 * Records the answers to a request that is about to be sent. A response frame does not name its
 * method, so this hangs on the entry that waits for it; the shared frame router stays as it is.
 */
export function observeLocalResponses(
  id: string,
  pending: ReadonlyMap<string, WebRuntimePendingRequest>,
  subscriptions: ReadonlyMap<string, WebRuntimeTransportSubscription>
): void {
  const request = pending.get(id)
  if (request) {
    const { method, resolve } = request
    request.resolve = (response) => {
      recordLocalResponse(method, response)
      resolve(response)
    }
    return
  }
  const subscription = subscriptions.get(id)
  // A subscription replayed after a reconnect is the same object under a new id.
  if (subscription && !observed.has(subscription)) {
    observed.add(subscription)
    const { method, callbacks } = subscription
    subscription.callbacks = {
      ...callbacks,
      onResponse: (response) => {
        recordLocalResponse(method, response)
        callbacks.onResponse(response)
      }
    }
  }
}
