import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { MurcottdManagedServing } from './murcottd-managed-serving'
import { verifyManagedTunnelServing } from './murcottd-managed-tunnel'

/** Return unverifiable on failures rather than throwing. */
export function verifyMurcottdManagedServing(
  userDataPath: string,
  selector: string
): Promise<MurcottdManagedServing> {
  return Promise.resolve()
    .then(async () => verifyManagedTunnelServing(await resolveEnvironment(userDataPath, selector)))
    .catch((error: unknown) => ({ state: 'unverifiable', detail: String(error) }))
}
