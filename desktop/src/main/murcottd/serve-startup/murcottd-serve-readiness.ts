import type { ServeReadiness } from '../../server/serve-readiness'
import type { MurcottRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { buildServePairingReadiness } from '../../server/serve-pairing-readiness'
import type { MurcottdHealth } from '../diagnostics/murcottd-health'
import type { MurcottdOptions } from './murcottd-start-contract'

export async function buildMurcottdServeReadiness(input: {
  options: MurcottdOptions
  runtimeId: string
  rpc: Pick<MurcottRuntimeRpcServer, 'getWebSocketEndpoint' | 'createPairingOffer'>
  collectHealth: () => Promise<MurcottdHealth>
}): Promise<ServeReadiness> {
  return {
    runtimeId: input.runtimeId,
    ...(await buildServePairingReadiness(input.options, input.rpc)),
    // WSL CLI reconciliation runs only in desktop launch, so no repair is pending here.
    managedWslCliReconciliation: 'settled',
    // Deployers inspect readiness health to reject hosts whose terminal daemon is unavailable.
    health: await input.collectHealth()
  }
}
