// Export only additions from older builds by subtracting prior migrations from a profile copy.
import type {
  MurcottdMigrationCatalogPayload,
  MurcottdMigrationDormantStatePayload,
  MurcottdMigrationManifest,
  MurcottdMigrationManifestSource
} from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { StoreRuntimeState } from '../../../loading-store/store-runtime-state'
import { subtractMurcottdSourceCatalogState } from './murcottd-source-catalog-subtraction'
import {
  collectMurcottdMigrationUntransferredDependencyCensus,
  type MurcottdMigrationSourceDependencyCensus
} from '../sessions/murcottd-source-dependency-census'
import { subtractMurcottdMigrationSourceDormantState } from '../dormancy/murcottd-source-dormant-subtraction'
import { collectMurcottdMigrationSourceDormantState } from '../dormancy/murcottd-source-dormant-state'
import { subtractMurcottdMigrationScopeWorkspaceSession } from '../sessions/murcottd-source-workspace-session-subtraction'

export type MurcottdMigrationDeltaView = {
  getRepos: () => Repo[]
  getFolderWorkspaces: () => FolderWorkspace[]
  getProjectGroups: () => ProjectGroup[]
  collectMurcottdMigrationSourceDormantState: (
    source: MurcottdMigrationManifestSource,
    catalog: MurcottdMigrationCatalogPayload,
    destinationEnvironmentId?: string
  ) => MurcottdMigrationDormantStatePayload
  inspectMurcottdMigrationUntransferredDependencies: (
    manifest: MurcottdMigrationManifest
  ) => MurcottdMigrationSourceDependencyCensus
}

/** moved includes today's edits to previously migrated rows. */
export function createMurcottdMigrationDeltaView(
  runtime: Pick<StoreRuntimeState, 'state' | 'terminalScrollbackSnapshotStorage'>,
  moved: MurcottdMigrationManifest
): MurcottdMigrationDeltaView {
  const state = structuredClone(runtime.state)
  subtractMurcottdSourceCatalogState(state, moved)
  subtractMurcottdMigrationSourceDormantState(state, moved)
  // The server owns the moved projects' tabs now, even ones the older build left unmovable.
  subtractMurcottdMigrationScopeWorkspaceSession(state, moved)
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
