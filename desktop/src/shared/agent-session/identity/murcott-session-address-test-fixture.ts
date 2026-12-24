import { isMurcottSessionId, type MurcottSessionId } from './murcott-session-address'

/** A literal Murcott session id for a test, checked by the same predicate production uses. */
export function testMurcottSessionId(id: string): MurcottSessionId {
  if (!isMurcottSessionId(id)) {
    throw new Error(`Not an Murcott session id: ${id}`)
  }
  return id
}
