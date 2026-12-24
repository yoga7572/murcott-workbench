import { isAgentSessionId } from './agent-session-id'
import { isTerminalHandle } from '../../terminal/terminal-handle-prefix'
import { MURCOTT_SESSION_ADDRESS_PREFIX } from './murcott-session-address-prefix'

/** Murcott-minted structured session identity (record id/MURCOTT_AGENT_SESSION_ID), never provider identity. Orchestration stores bare lineage-root ids after /clear,
 * not live replacement ids; derive mail spelling murcott_session_id:<id> alongside run:/dispatch: addresses.
 * Resolve execution location from records. PTYs have no id today; never use pane keys because later agents inherit panes. */

declare const murcottSessionIdBrand: unique symbol
declare const murcottSessionAddressBrand: unique symbol

/** A bare Murcott session id; only `isMurcottSessionId` and `parseMurcottSessionAddress` produce one. */
export type MurcottSessionId = string & { readonly [murcottSessionIdBrand]: true }
/** An `murcott_session_id:<id>` mail address; only `formatMurcottSessionAddress` produces one. */
export type MurcottSessionAddress = string & { readonly [murcottSessionAddressBrand]: true }

export function isMurcottSessionId(id: string): id is MurcottSessionId {
  return isAgentSessionId(id) && !isTerminalHandle(id)
}

/** A plain random UUID; the agent is on the record, never in the ID. */
export function createMurcottSessionId(randomUuid: () => string): MurcottSessionId {
  const id = randomUuid()
  // Always true for a UUID; the check brands the id without a type assertion.
  if (!isMurcottSessionId(id)) {
    throw new Error(`Not an Murcott session id: ${id}`)
  }
  return id
}

export function formatMurcottSessionAddress(
  murcottSessionId: MurcottSessionId
): MurcottSessionAddress {
  const address = `${MURCOTT_SESSION_ADDRESS_PREFIX}${murcottSessionId}`
  // Always true for a checked id; the check brands the address without a type assertion.
  if (!isMurcottSessionAddress(address)) {
    throw new Error(`Not an Murcott session id: ${murcottSessionId}`)
  }
  return address
}

/** The bare Murcott session id of an `murcott_session_id:<id>` address; anything else reads as null. */
export function parseMurcottSessionAddress(
  address: string | null | undefined
): MurcottSessionId | null {
  if (!address?.startsWith(MURCOTT_SESSION_ADDRESS_PREFIX)) {
    return null
  }
  const id = address.slice(MURCOTT_SESSION_ADDRESS_PREFIX.length)
  return isMurcottSessionId(id) ? id : null
}

function isMurcottSessionAddress(address: string): address is MurcottSessionAddress {
  return parseMurcottSessionAddress(address) !== null
}
