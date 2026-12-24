/** Registered destinations must abort/prove empty, then unregister before fence release so later starts cannot reclaim the host. Never-registered destinations held nothing. */
import { removeManagedMurcottdEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-managed-murcottd-store'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { closeMurcottdManagedTunnel } from '../../lifecycle/murcottd-managed-tunnel'
import {
  abortMurcottdMigrationCutover,
  type MurcottdMigrationAbortResult,
  type MurcottdMigrationCutoverContext,
  type MurcottdMigrationDestinationCatalog
} from './murcottd-migration-cutover-coordinator'
import { findMurcottdMigrationSourceCutoverForTarget } from '../../../persistence/migrating-murcottd-catalog/cutover-journals/murcottd-migration-cutover-journal'
import {
  releaseMurcottdMigrationFence,
  releaseUndeployedMigrationFence
} from '../../../ssh/migration-source/murcottd-migration-source-fence'

export async function abandonMurcottdConversion(args: {
  userDataPath: string
  store: MurcottdMigrationCutoverContext['store']
  claims: MurcottdMigrationCutoverContext['claims']
  targetId: string
  destinationFor: (environment: KnownRuntimeEnvironment) => MurcottdMigrationDestinationCatalog
}): Promise<MurcottdMigrationAbortResult | 'none'> {
  const cutover = findMurcottdMigrationSourceCutoverForTarget(args.userDataPath, args.targetId)
  // Committed delta chains resolve only through the delta flow.
  if (!cutover || cutover.supersedesMigrationId) {
    return 'none'
  }
  const isRegistered = async (id: string): Promise<boolean> =>
    (await listEnvironments(args.userDataPath)).some((entry) => entry.id === id)
  const environment = (await listEnvironments(args.userDataPath)).find(
    (entry) => entry.id === cutover.destinationEnvironmentId
  )
  if (!environment) {
    await releaseUndeployedMigrationFence({ ...args, isDestinationRegistered: isRegistered })
    return 'none'
  }
  const context = { ...args, destination: args.destinationFor(environment) }
  return abortMurcottdMigrationCutover(context, cutover.migrationId, async (aborted) => {
    await closeMurcottdManagedTunnel(environment.id).catch(() => undefined)
    await removeManagedMurcottdEnvironment(args.userDataPath, environment.id)
    await releaseMurcottdMigrationFence(context, aborted)
  })
}
