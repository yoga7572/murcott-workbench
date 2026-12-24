import { MAX_MURCOTTD_MIGRATION_STAGED_CATALOGS } from '../../../shared/murcottd-migration/murcottd-migration-staged-catalog-validation'
import { MURCOTTD_CATALOG_COMMIT_DOMAINS } from './catalog-commit/murcottd-catalog-commit-domains'
import { MURCOTTD_MIGRATION_MANIFEST_VERSION } from '../../../shared/murcottd-migration/murcottd-migration-manifest-validation'
import type {
  MurcottdMigrationCatalogAbortResult,
  MurcottdMigrationCatalogReference,
  MurcottdMigrationCatalogReferenceAbortResult,
  MurcottdMigrationCatalogState,
  MurcottdMigrationImportReceipt,
  MurcottdMigrationManifest
} from '../../../shared/murcottd-migration/murcottd-migration-manifest'
import type {
  MurcottdMigrationSnapshotChunkRequest,
  MurcottdMigrationSnapshotChunkResult
} from '../../../shared/murcottd-migration/murcottd-migration-scrollback'
import type {
  MurcottdMigrationBlobChunkRequest,
  MurcottdMigrationBlobChunkResult,
  MurcottdMigrationBlobDescriptor
} from '../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import type { RepoLifecycleOperations } from '../loading-store/project-catalog/repo-lifecycle-operations'
import type { StoreRuntimeState } from '../loading-store/store-runtime-state'

import { scheduleSave } from '../loading-store/profile-writing/write-scheduling'
import type { WriteSchedulingOperations } from '../loading-store/profile-writing/write-scheduling'
import {
  applyPreparedMurcottdMigrationCatalog,
  assertMurcottdMigrationReceiptMatchesManifest,
  assertSameMurcottdMigrationManifest,
  prepareMurcottdMigrationCatalog,
  type PreparedMurcottdMigrationCatalog
} from './catalog-commit/murcottd-catalog-records'
import {
  expireMurcottdMigrationStages,
  findMurcottdMigrationImportReceipt,
  isLiveMurcottdMigrationStage,
  recordMurcottdMigrationCommitWriteGeneration,
  recordMurcottdMigrationImportReceipt,
  type MurcottdMigrationCommitGenerationRuntime
} from './catalog-commit/murcottd-catalog-receipt-ledger'
import {
  abortMurcottdMigrationSnapshots,
  assertMurcottdMigrationSnapshotsReady,
  commitMurcottdMigrationSnapshots,
  inspectMurcottdMigrationSnapshotUploads,
  pruneMurcottdMigrationSnapshotStaging,
  stageMurcottdMigrationSnapshotChunk
} from './terminal-history/murcottd-scrollback-snapshot-transfer'
import {
  abortMurcottdMigrationBlobs,
  assertMurcottdMigrationBlobSetMatches,
  assertMurcottdMigrationBlobsReady,
  commitMurcottdMigrationBlobs,
  inspectMurcottdMigrationBlobUploads,
  pruneMurcottdMigrationBlobStaging,
  stageMurcottdMigrationBlobChunk
} from './blob-transfer/murcottd-migration-blob-staging'
import { withStagedAutomationRunHistory } from './catalog-commit/murcottd-staged-automation-run-history'
import { assertMurcottdMigrationBlobContentsValid } from './blob-transfer/murcottd-migration-blob-installers'
import {
  abortMurcottdMigrationCatalogByReference,
  committedMigrations,
  stagedManifests
} from './catalog-commit/murcottd-catalog-reference-abort'

type MurcottdCatalogImportRuntime = MurcottdMigrationCommitGenerationRuntime &
  Pick<
    StoreRuntimeState,
    'state' | 'terminalScrollbackSnapshotStorage' | 'murcottdMigrationBlobRoot'
  >

const murcottdCatalogImportContext = Symbol('MurcottdCatalogImportPersistence')
type MurcottdCatalogImportContext = {
  runtime: MurcottdCatalogImportRuntime
  repos: RepoLifecycleOperations
  scheduling: WriteSchedulingOperations
}

// Manifests arrive parsed; the RPC boundary verified the digest over the bytes as sent.

export class MurcottdCatalogImportPersistence {
  readonly [murcottdCatalogImportContext]: MurcottdCatalogImportContext

  constructor(
    runtime: MurcottdCatalogImportRuntime,
    repos: RepoLifecycleOperations,
    scheduling: WriteSchedulingOperations
  ) {
    this[murcottdCatalogImportContext] = { runtime, repos, scheduling }
  }

  stageMurcottdMigrationCatalog(
    manifest: MurcottdMigrationManifest,
    options: { now?: () => Date } = {}
  ): MurcottdMigrationCatalogState {
    const context = this[murcottdCatalogImportContext]
    const now = options.now ?? (() => new Date())
    if (expireMurcottdMigrationStages(context.runtime.state, now().getTime())) {
      scheduleSave(context.scheduling, ['murcottdMigrationStagedCatalogs'])
    }
    pruneMurcottdMigrationSnapshotStaging(
      stagedManifests(context.runtime.state),
      context.runtime.terminalScrollbackSnapshotStorage
    )
    pruneMurcottdMigrationBlobStaging(
      stagedManifests(context.runtime.state),
      committedMigrations(context.runtime.state),
      context.runtime.murcottdMigrationBlobRoot
    )
    const current = migrationCatalogState(context.runtime, manifest)
    if (current.state === 'committed') {
      return current
    }
    prepareMurcottdMigrationCatalog(manifest, context.runtime.state)
    if (current.state === 'staged') {
      return current
    }
    const staged = context.runtime.state.murcottdMigrationStagedCatalogs ?? []
    if (staged.length >= MAX_MURCOTTD_MIGRATION_STAGED_CATALOGS) {
      throw new Error('murcottd_migration_staging_capacity_exceeded')
    }
    const stagedAt = now().toISOString()
    context.runtime.state.murcottdMigrationStagedCatalogs = [
      ...staged,
      {
        version: MURCOTTD_MIGRATION_MANIFEST_VERSION,
        manifest: structuredClone(manifest),
        stagedAt
      }
    ]
    scheduleSave(context.scheduling, ['murcottdMigrationStagedCatalogs'])
    return stagedCatalogState(manifest, stagedAt, context.runtime)
  }

  stageMurcottdMigrationSnapshotChunk(
    request: MurcottdMigrationSnapshotChunkRequest
  ): MurcottdMigrationSnapshotChunkResult {
    const context = this[murcottdCatalogImportContext]
    return stageMurcottdMigrationSnapshotChunk({
      stagedManifest:
        stagedManifests(context.runtime.state).find(
          (manifest) => manifest.migrationId === request.migrationId
        ) ?? null,
      storage: context.runtime.terminalScrollbackSnapshotStorage,
      request
    })
  }

  stageMurcottdMigrationBlobChunk(
    request: MurcottdMigrationBlobChunkRequest
  ): MurcottdMigrationBlobChunkResult {
    const context = this[murcottdCatalogImportContext]
    return stageMurcottdMigrationBlobChunk({
      stagedManifest:
        stagedManifests(context.runtime.state).find(
          (manifest) => manifest.migrationId === request.migrationId
        ) ?? null,
      root: context.runtime.murcottdMigrationBlobRoot,
      request
    })
  }

  /** Omitted expectedBlobs preserves older senders' commit behavior. */
  commitStagedMurcottdMigrationCatalog(
    manifest: MurcottdMigrationManifest,
    options: { now?: () => Date; expectedBlobs?: readonly MurcottdMigrationBlobDescriptor[] } = {}
  ): MurcottdMigrationCatalogState {
    const context = this[murcottdCatalogImportContext]
    const current = migrationCatalogState(context.runtime, manifest)
    if (current.state === 'committed') {
      return current
    }
    if (current.state !== 'staged') {
      throw new Error('murcottd_migration_catalog_not_staged')
    }
    const blobRoot = context.runtime.murcottdMigrationBlobRoot
    assertMurcottdMigrationSnapshotsReady(
      manifest,
      context.runtime.terminalScrollbackSnapshotStorage
    )
    if (options.expectedBlobs) {
      assertMurcottdMigrationBlobSetMatches(manifest, blobRoot, options.expectedBlobs)
    }
    assertMurcottdMigrationBlobsReady(manifest, blobRoot)
    assertMurcottdMigrationBlobContentsValid(manifest, blobRoot)
    const prepared = prepareMurcottdMigrationCatalog(
      withStagedAutomationRunHistory(manifest, blobRoot),
      context.runtime.state
    )
    commitMurcottdMigrationSnapshots(manifest, context.runtime.terminalScrollbackSnapshotStorage)
    commitMurcottdMigrationBlobs(manifest, blobRoot)
    const receipt = commitPreparedCatalog(context, manifest, prepared, options.now)
    const generationBefore = context.runtime.writeGeneration
    scheduleSave(context.scheduling, MURCOTTD_CATALOG_COMMIT_DOMAINS)
    recordMurcottdMigrationCommitWriteGeneration(context.runtime, manifest, generationBefore)
    return committedCatalogState(receipt)
  }

  abortStagedMurcottdMigrationCatalog(
    manifest: MurcottdMigrationManifest
  ): MurcottdMigrationCatalogAbortResult {
    const context = this[murcottdCatalogImportContext]
    const current = migrationCatalogState(context.runtime, manifest)
    if (current.state === 'committed' || current.state === 'absent') {
      return { ...current, aborted: false }
    }
    // Staged rows are dormant and unreferenced outside this stage.
    context.runtime.state.murcottdMigrationStagedCatalogs = (
      context.runtime.state.murcottdMigrationStagedCatalogs ?? []
    ).filter((entry) => entry.manifest.migrationId !== manifest.migrationId)
    abortMurcottdMigrationSnapshots(manifest, context.runtime.terminalScrollbackSnapshotStorage)
    abortMurcottdMigrationBlobs(manifest, context.runtime.murcottdMigrationBlobRoot)
    scheduleSave(context.scheduling, ['murcottdMigrationStagedCatalogs'])
    return { ...absentCatalogState(manifest), aborted: true }
  }

  /** Use the stored manifest when the source cannot send one. */
  abortStagedMurcottdMigrationCatalogByReference(
    reference: MurcottdMigrationCatalogReference
  ): MurcottdMigrationCatalogReferenceAbortResult {
    return abortMurcottdMigrationCatalogByReference(
      this[murcottdCatalogImportContext].runtime.state,
      reference,
      (manifest) => this.abortStagedMurcottdMigrationCatalog(manifest)
    )
  }

  getMurcottdMigrationCatalogState(
    manifest: MurcottdMigrationManifest
  ): MurcottdMigrationCatalogState {
    const context = this[murcottdCatalogImportContext]
    return migrationCatalogState(context.runtime, manifest)
  }

  hasStagedMurcottdMigrationCatalog(now: number = Date.now()): boolean {
    return (
      this[murcottdCatalogImportContext].runtime.state.murcottdMigrationStagedCatalogs ?? []
    ).some((entry) => isLiveMurcottdMigrationStage(entry.stagedAt, now))
  }
}

function commitPreparedCatalog(
  context: MurcottdCatalogImportContext,
  manifest: MurcottdMigrationManifest,
  prepared: PreparedMurcottdMigrationCatalog,
  now?: () => Date
): MurcottdMigrationImportReceipt {
  applyPreparedMurcottdMigrationCatalog(prepared, context.runtime.state, context.repos)
  const receipt: MurcottdMigrationImportReceipt = {
    version: MURCOTTD_MIGRATION_MANIFEST_VERSION,
    migrationId: manifest.migrationId,
    manifestSha256: manifest.manifestSha256,
    source: structuredClone(manifest.source),
    importedAt: (now ?? (() => new Date()))().toISOString(),
    repositoryIds: prepared.repositories.map((repo) => repo.id),
    projectGroupIds: prepared.projectGroups.map((group) => group.id),
    folderWorkspaceIds: prepared.folderWorkspaces.map((workspace) => workspace.id)
  }
  context.runtime.state.murcottdMigrationStagedCatalogs = (
    context.runtime.state.murcottdMigrationStagedCatalogs ?? []
  ).filter((entry) => entry.manifest.migrationId !== manifest.migrationId)
  recordMurcottdMigrationImportReceipt(context.runtime.state, receipt)
  return receipt
}

function migrationCatalogState(
  runtime: MurcottdCatalogImportRuntime,
  manifest: MurcottdMigrationManifest
): MurcottdMigrationCatalogState {
  const { state } = runtime
  const receipt = findMurcottdMigrationImportReceipt(state, manifest)
  if (receipt) {
    assertCommittedReceipt(receipt, manifest)
    return committedCatalogState(receipt)
  }
  const staged = state.murcottdMigrationStagedCatalogs?.find(
    (entry) => entry.manifest.migrationId === manifest.migrationId
  )
  if (!staged) {
    return absentCatalogState(manifest)
  }
  assertSameMurcottdMigrationManifest(staged.manifest, manifest)
  return stagedCatalogState(manifest, staged.stagedAt, runtime)
}

// A committed receipt stays authoritative even after live rows and snapshots change.
function assertCommittedReceipt(
  receipt: MurcottdMigrationImportReceipt,
  manifest: MurcottdMigrationManifest
): void {
  if (receipt.manifestSha256 !== manifest.manifestSha256) {
    throw new Error('murcottd_migration_id_reused_with_different_manifest')
  }
  assertMurcottdMigrationReceiptMatchesManifest(receipt, manifest)
}

function absentCatalogState(manifest: MurcottdMigrationManifest): MurcottdMigrationCatalogState {
  return {
    state: 'absent',
    migrationId: manifest.migrationId,
    manifestSha256: manifest.manifestSha256
  }
}

function stagedCatalogState(
  manifest: MurcottdMigrationManifest,
  stagedAt: string,
  runtime: MurcottdCatalogImportRuntime
): MurcottdMigrationCatalogState {
  const snapshotUploads = inspectMurcottdMigrationSnapshotUploads(
    manifest,
    runtime.terminalScrollbackSnapshotStorage
  )
  // Omit absent uploads to preserve older hosts' response shape.
  const blobUploads = inspectMurcottdMigrationBlobUploads(
    manifest,
    runtime.murcottdMigrationBlobRoot
  )
  return {
    state: 'staged',
    migrationId: manifest.migrationId,
    manifestSha256: manifest.manifestSha256,
    stagedAt,
    ...(snapshotUploads ? { snapshotUploads } : {}),
    ...(blobUploads ? { blobUploads } : {})
  }
}

function committedCatalogState(
  receipt: MurcottdMigrationImportReceipt
): MurcottdMigrationCatalogState {
  return {
    state: 'committed',
    migrationId: receipt.migrationId,
    manifestSha256: receipt.manifestSha256,
    receipt: structuredClone(receipt)
  }
}
