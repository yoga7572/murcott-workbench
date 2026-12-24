import {
  isMurcottSessionId,
  type MurcottSessionId
} from '../../../../../shared/agent-session/identity/murcott-session-address'
import {
  clearedInto,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from './structured-session-lineage'

type ClearLineageReader = Pick<
  AgentSessionRecordReader,
  'listRecords' | 'lineageRevision' | 'listClearedFrom' | 'latestClearedFrom'
>

/** Address by the /clear root to preserve Runs and mail; without records, retain the supplied id. */
export function canonicalMurcottSessionId(
  murcottSessionId: MurcottSessionId,
  store: ClearLineageReader | null = readAgentSessionRecordStore()
): MurcottSessionId {
  return createCanonicalMurcottSessionResolver(store)(murcottSessionId)
}

/** A chat row's Murcott session ID: its conversation's /clear root, from one lineage index. */
export function createChatMurcottSessionIdResolver(
  store: ClearLineageReader | null = readAgentSessionRecordStore()
): (sessionId: string) => string {
  const root = createCanonicalMurcottSessionResolver(store)
  return (sessionId) => (isMurcottSessionId(sessionId) ? root(sessionId) : sessionId)
}

/** Clear edges per lineage revision: mail checks ask per message, and must not rescan every record each time. */
const clearEdgesByRevision = new WeakMap<object, ReadonlyMap<string, string>>()

export function createCanonicalMurcottSessionResolver(
  store: ClearLineageReader | null
): (id: MurcottSessionId) => MurcottSessionId {
  if (!store) {
    return (id) => id
  }
  if (store.latestClearedFrom) {
    return (id) =>
      canonicalMurcottSessionFromPredecessor(
        id,
        (session) => store.latestClearedFrom!(session) ?? undefined
      )
  }
  if (store.listClearedFrom) {
    return (id) =>
      canonicalMurcottSessionFromPredecessor(id, (session) =>
        store.listClearedFrom!(session).at(-1)
      )
  }
  const revision = store.lineageRevision?.()
  let clearedFrom = revision ? clearEdgesByRevision.get(revision) : undefined
  if (!clearedFrom) {
    const edges = new Map<string, string>()
    for (const record of store.listRecords()) {
      const next = clearedInto(record)
      if (next) {
        edges.set(next, record.sessionId)
      }
    }
    clearedFrom = edges
    if (revision) {
      clearEdgesByRevision.set(revision, edges)
    }
  }
  const edges = clearedFrom
  return (id) => canonicalMurcottSessionFromEdges(id, edges)
}

export function canonicalMurcottSessionFromEdges(
  murcottSessionId: MurcottSessionId,
  clearedFrom: ReadonlyMap<string, string>
): MurcottSessionId {
  return canonicalMurcottSessionFromPredecessor(murcottSessionId, (id) => clearedFrom.get(id))
}

function canonicalMurcottSessionFromPredecessor(
  murcottSessionId: MurcottSessionId,
  predecessor: (id: string) => string | undefined
): MurcottSessionId {
  // The visited set bounds corrupt chains; valid clear lineage is acyclic.
  let root: string = murcottSessionId
  const earlier = new Set([root])
  let prior = predecessor(root)
  while (prior && !earlier.has(prior)) {
    earlier.add(prior)
    root = prior
    prior = predecessor(root)
  }
  // Record ids are minted as Murcott session ids; one that is not cannot name the conversation.
  return isMurcottSessionId(root) ? root : murcottSessionId
}
