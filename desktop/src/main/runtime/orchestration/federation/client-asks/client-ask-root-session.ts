import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MurcottRuntimeService } from '../../../murcott-runtime'
import { resolveOrchestrationParty } from '../../addressing/orchestration-party'
import { botOfSession } from '../../../../bots/bot-session-tabs'
import {
  formatMurcottSessionAddress,
  isMurcottSessionId,
  parseMurcottSessionAddress
} from '../../../../../shared/agent-session/identity/murcott-session-address'

// Coordinator chains are a few levels deep; the bound only stops a corrupt cycle.
const MAX_CHAIN = 32

/** The chat an asker acts for: itself, or for a worker, the coordinator at the top of its chain, so an
 *  introduction made in a chat covers the workers started from it. */
export function clientAskRootSession(db: OrchestrationDb, address: string): string {
  let current = address
  const seen = new Set<string>([current])
  for (let depth = 0; depth < MAX_CHAIN; depth += 1) {
    const dispatch = db.getLatestDispatchForTerminal(current)
    const coordinator = dispatch ? db.getRun(dispatch.run_id)?.coordinator_handle : null
    if (!coordinator || seen.has(coordinator)) {
      return current
    }
    seen.add(coordinator)
    current = coordinator
  }
  return current
}

/** The agent ID a caller acts for when listing or messaging paired computers: its own chat's agent,
 *  or for a worker, the agent owning the coordinator at the top of its chain. Resolves the caller's
 *  host mailbox address (including minted worker handles and terminal handles) before walking. */
export function clientAskCallerBotId(
  runtime: Pick<MurcottRuntimeService, 'bots' | 'getExistingOrchestrationDbForReceipts'>,
  caller: string | null | undefined
): string | null {
  if (!caller) {
    return null
  }
  const db = runtime.getExistingOrchestrationDbForReceipts()
  const rawAddress = isMurcottSessionId(caller) ? formatMurcottSessionAddress(caller) : caller
  let address = rawAddress
  if (db) {
    try {
      address = resolveOrchestrationParty(rawAddress, db).address
    } catch {
      address = rawAddress
    }
  }
  const root = db ? clientAskRootSession(db, address) : address
  const sessionId = parseMurcottSessionAddress(root)
  return (sessionId && botOfSession(runtime.bots, sessionId)?.id) ?? null
}
