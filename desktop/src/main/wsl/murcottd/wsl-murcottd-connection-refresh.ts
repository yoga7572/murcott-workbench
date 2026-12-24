/** A reconnect that found the same murcottd on the same port keeps its bridge; only its facts change. */
import type { WslMurcottdConnection } from './wsl-murcottd-connection-types'
import type { WslMurcottdLaunch } from './wsl-murcottd-launch-contract'

/** The connection with the launch's facts and offer, or null when none of them changed. */
export function refreshedWslMurcottdConnection(
  connection: WslMurcottdConnection,
  launch: Extract<WslMurcottdLaunch, { outcome: 'ready' }>,
  pairingOffer: string
): WslMurcottdConnection | null {
  const deferredUpdate = launch.deferredUpdate ?? null
  const changed =
    pairingOffer !== connection.pairingOffer ||
    launch.fullVersion !== connection.fullVersion ||
    launch.pid !== connection.pid ||
    JSON.stringify(deferredUpdate) !== JSON.stringify(connection.deferredUpdate)
  if (!changed) {
    return null
  }
  const { fullVersion, pid } = launch
  return { ...connection, pairingOffer, fullVersion, pid, deferredUpdate }
}
