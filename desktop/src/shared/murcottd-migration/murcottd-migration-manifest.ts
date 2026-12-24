import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { Automation } from '../automations/automation-definition'
import type { AutomationRun } from '../automations/history/automation-run'
import type { MurcottdMigrationManifestVersion } from './murcottd-migration-manifest-validation'
import type { ProjectGroup } from '../project/groups/project-group-types'
import type { Repo } from '../repository/repo-types'
import type { SparsePreset } from '../worktree/create-types'
import type { WorkspaceLineage, WorktreeLineage } from '../worktree/lineage-types'
import type { WorktreeMeta } from '../worktree/meta-types'
import type { RetiredNameRegistry } from '../worktree/naming/retired-name-registry'
import type { WorkspaceSessionState } from '../workspace-session/workspace-session-state-types'
import type { MurcottdMigrationClientStatePayload } from './murcottd-migration-client-state'
import type {
  MurcottdMigrationSnapshotUploadState,
  MurcottdMigrationTerminalScrollbackSnapshot
} from './murcottd-migration-scrollback'
import type { MurcottdMigrationBlobUploadState } from './murcottd-migration-blob-transfer'

import { isRecord } from './murcottd-migration-manifest-fields'

/** The relay-era SSH source: on the wire it never carries `kind` (see murcottd-migration-source-kind). */
export type MurcottdMigrationSshManifestSource = {
  sshTargetId: string
  sshTargetGeneration: number | null
  targetLabel: string
}

/** Explicit desktop WSL project scope prevents destination path inference; generation orders delta moves. */
export type MurcottdMigrationLocalWslManifestSource = {
  kind: 'local-wsl'
  distro: string
  /** The distro's registry id, when known: a re-registered distro of the same name is another one. */
  distroGuid?: string
  scopeRepoIds: string[]
  scopeFolderWorkspaceIds: string[]
  generation: number
}

export type MurcottdMigrationManifestSource =
  | MurcottdMigrationSshManifestSource
  | MurcottdMigrationLocalWslManifestSource

export type MurcottdMigrationCatalogPayload = {
  repositories: Repo[]
  projectGroups: ProjectGroup[]
  folderWorkspaces: FolderWorkspace[]
  dormantState?: MurcottdMigrationDormantStatePayload
}

export type MurcottdMigrationDormantWorktreeMeta = {
  sourceKey: string
  worktreeId: string
  meta: WorktreeMeta
}

export type MurcottdMigrationDormantWorktreeLineage = {
  sourceKey: string
  worktreeId: string
  lineage: WorktreeLineage
}

export type MurcottdMigrationDormantWorkspaceLineage = {
  sourceKey: string
  childWorkspaceKey: string
  lineage: WorkspaceLineage
}

export type MurcottdMigrationDormantRetiredNames = {
  repoId: string
  registry: RetiredNameRegistry
}

export type MurcottdMigrationDormantRetirementNamespace = {
  sourceNamespaceKeys: string[]
  namespaceKey: string
  registry: RetiredNameRegistry
}

export type MurcottdMigrationAutomationRunHistoryRef = {
  sha256: string
  byteLength: number
}

export type MurcottdMigrationDormantStatePayload = {
  version: 1
  worktreeMeta: MurcottdMigrationDormantWorktreeMeta[]
  worktreeLineage: MurcottdMigrationDormantWorktreeLineage[]
  workspaceLineage: MurcottdMigrationDormantWorkspaceLineage[]
  sparsePresets: SparsePreset[]
  retiredWorktreeNames: MurcottdMigrationDormantRetiredNames[]
  retiredWorktreeNamespaces: MurcottdMigrationDormantRetirementNamespace[]
  workspaceSession?: WorkspaceSessionState
  terminalScrollbackSnapshots?: MurcottdMigrationTerminalScrollbackSnapshot[]
  automations?: Automation[]
  /** Inline runs, as older desktops send them; never alongside `automationRunHistory`. */
  automationRuns?: AutomationRun[]
  /** Digest of the runs sent as an `automation-run-history` blob, so history never bounds the manifest. */
  automationRunHistory?: MurcottdMigrationAutomationRunHistoryRef
  /** Client-owned durable intent projected to the destination authority. */
  clientState?: MurcottdMigrationClientStatePayload
}

export type MurcottdMigrationManifest = {
  version: MurcottdMigrationManifestVersion
  migrationId: string
  createdAt: string
  source: MurcottdMigrationManifestSource
  payload: MurcottdMigrationCatalogPayload
  /** Destination runtime identity used to re-key desktop routing after commit. */
  destinationEnvironmentId?: string
  manifestSha256: string
}

export type MurcottdMigrationImportReceipt = {
  version: MurcottdMigrationManifestVersion
  migrationId: string
  manifestSha256: string
  source: MurcottdMigrationManifestSource
  importedAt: string
  repositoryIds: string[]
  projectGroupIds: string[]
  folderWorkspaceIds: string[]
}

export type MurcottdMigrationStagedCatalog = {
  version: MurcottdMigrationManifestVersion
  manifest: MurcottdMigrationManifest
  stagedAt: string
}

export type MurcottdMigrationCatalogState =
  | {
      state: 'absent'
      migrationId: string
      manifestSha256: string
    }
  | {
      state: 'staged'
      migrationId: string
      manifestSha256: string
      stagedAt: string
      snapshotUploads?: MurcottdMigrationSnapshotUploadState[]
      /** Blobs staged so far; absent from hosts without the blob channel. */
      blobUploads?: MurcottdMigrationBlobUploadState[]
    }
  | {
      state: 'committed'
      migrationId: string
      manifestSha256: string
      receipt: MurcottdMigrationImportReceipt
    }

export type MurcottdMigrationCatalogAbortResult = MurcottdMigrationCatalogState & {
  aborted: boolean
  durableAbsent?: true
}

export type MurcottdMigrationCatalogReference = Pick<
  MurcottdMigrationManifest,
  'migrationId' | 'manifestSha256'
>

/** An abort by reference: no receipt, since an evicted one is rebuilt only from the manifest. */
export type MurcottdMigrationCatalogReferenceAbortResult = MurcottdMigrationCatalogReference & {
  state: 'absent' | 'committed'
  aborted: boolean
  durableAbsent?: true
  /** The receipt was flushed before this answer; older hosts never send it. */
  durableCommitted?: true
}

export function murcottdMigrationManifestHashInput(
  manifest: Omit<MurcottdMigrationManifest, 'manifestSha256'>
): string {
  return serializeMurcottdMigrationValue(manifest)
}

export function serializeMurcottdMigrationValue(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value))
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue)
  }
  if (!isRecord(value)) {
    return value
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, canonicalizeJsonValue(entry)])
  )
}
