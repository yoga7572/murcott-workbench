// Offer "Move anyway" only when a consent-free preview shows it clears the blockers.
import type { StoreRuntimeState } from '../../../loading-store/store-runtime-state'
import { collectMurcottdMigrationUntransferredDependencyCensus } from '../sessions/murcottd-source-dependency-census'
import { collectMurcottdMigrationSourceDormantState } from '../dormancy/murcottd-source-dormant-state'
import type { MurcottdMigrationDeltaView } from './murcottd-source-delta-view'

export function createMurcottdMigrationLeaveBehindView(
  runtime: Pick<StoreRuntimeState, 'state' | 'terminalScrollbackSnapshotStorage'>,
  targetId: string
): MurcottdMigrationDeltaView {
  // Read-only collectors make a shallow copy sufficient.
  const state = {
    ...runtime.state,
    sshTargets: runtime.state.sshTargets.map((target) =>
      target.id === targetId
        ? { ...target, managedServerLeaveBehind: { confirmedAt: new Date(0).toISOString() } }
        : target
    )
  }
  const storage = runtime.terminalScrollbackSnapshotStorage
  return {
    getRepos: () => state.repos,
    getFolderWorkspaces: () => state.folderWorkspaces,
    getProjectGroups: () => state.projectGroups,
    collectMurcottdMigrationSourceDormantState: (source, catalog, destinationEnvironmentId) =>
      collectMurcottdMigrationSourceDormantState(
        state,
        source,
        catalog,
        storage,
        destinationEnvironmentId
      ).payload,
    inspectMurcottdMigrationUntransferredDependencies: (manifest) =>
      collectMurcottdMigrationUntransferredDependencyCensus(state, manifest, storage)
  }
}
