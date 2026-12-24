import {
  parseMurcottSessionAddress,
  type MurcottSessionId
} from '../../../../../shared/agent-session/identity/murcott-session-address'
import { structuredWorkerMurcottSessionIdForIncarnation } from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { canonicalMurcottSessionId } from './canonical-murcott-session-id'

/** Resolve structured incarnations or chat addresses to bare session ids; PTYs have none. */
export function dispatchAssigneeMurcottSessionId(assignee: {
  handle: string
  processIncarnation: string | null | undefined
}): MurcottSessionId | null {
  const murcottSessionId =
    structuredWorkerMurcottSessionIdForIncarnation(assignee.processIncarnation) ??
    parseMurcottSessionAddress(assignee.handle)
  return murcottSessionId === null ? null : canonicalMurcottSessionId(murcottSessionId)
}
