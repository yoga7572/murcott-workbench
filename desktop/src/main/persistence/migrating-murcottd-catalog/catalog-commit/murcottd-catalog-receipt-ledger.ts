// Commit receipts remain authoritative indefinitely; abandoned stages expire.
import { MAX_MURCOTTD_MIGRATION_IMPORT_RECEIPTS } from '../../../../shared/murcottd-migration/murcottd-migration-manifest-validation'
import type {
  MurcottdMigrationImportReceipt,
  MurcottdMigrationManifest
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import { MAX_MURCOTTD_MIGRATION_EVICTED_RECEIPTS } from '../../../../shared/murcottd-migration/murcottd-migration-evicted-receipts'
import type { PersistedState } from '../../../../shared/murcott-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import {
  murcottdMigrationStagingKey,
  type MurcottdMigrationRequestIdentity
} from '../blob-transfer/murcottd-migration-staged-file'

// Allow a week for clients that went offline mid-move.
export const MURCOTTD_MIGRATION_STAGE_TTL_MS = 7 * 24 * 60 * 60 * 1000

export function findMurcottdMigrationImportReceipt(
  state: PersistedState,
  manifest: MurcottdMigrationManifest
): MurcottdMigrationImportReceipt | undefined {
  const receipt = state.murcottdMigrationImportReceipts?.find(
    (entry) => entry.migrationId === manifest.migrationId
  )
  if (receipt) {
    return receipt
  }
  const evicted = state.murcottdMigrationEvictedReceipts?.find(
    (entry) => entry.migrationId === manifest.migrationId
  )
  // Rebuild the remaining receipt fields from the manifest.
  return evicted
    ? {
        version: manifest.version,
        migrationId: evicted.migrationId,
        manifestSha256: evicted.manifestSha256,
        source: structuredClone(manifest.source),
        importedAt: evicted.importedAt,
        repositoryIds: manifest.payload.repositories.map((repo) => repo.id),
        projectGroupIds: manifest.payload.projectGroups.map((group) => group.id),
        folderWorkspaceIds: manifest.payload.folderWorkspaces.map((workspace) => workspace.id)
      }
    : undefined
}

/** Compact evicted receipts without losing proof of commit. */
export function recordMurcottdMigrationImportReceipt(
  state: PersistedState,
  receipt: MurcottdMigrationImportReceipt
): void {
  const receipts = [...(state.murcottdMigrationImportReceipts ?? []), receipt]
  const overflow = receipts.length - MAX_MURCOTTD_MIGRATION_IMPORT_RECEIPTS
  if (overflow > 0) {
    state.murcottdMigrationEvictedReceipts = [
      ...(state.murcottdMigrationEvictedReceipts ?? []),
      ...receipts.slice(0, overflow).map(({ migrationId, manifestSha256, importedAt }) => ({
        migrationId,
        manifestSha256,
        importedAt
      }))
    ].slice(-MAX_MURCOTTD_MIGRATION_EVICTED_RECEIPTS)
  }
  state.murcottdMigrationImportReceipts = receipts.slice(-MAX_MURCOTTD_MIGRATION_IMPORT_RECEIPTS)
}

export function isLiveMurcottdMigrationStage(stagedAt: string, now: number): boolean {
  return now - Date.parse(stagedAt) < MURCOTTD_MIGRATION_STAGE_TTL_MS
}

export function expireMurcottdMigrationStages(state: PersistedState, now: number): boolean {
  const staged = state.murcottdMigrationStagedCatalogs ?? []
  const live = staged.filter((entry) => isLiveMurcottdMigrationStage(entry.stagedAt, now))
  if (live.length === staged.length) {
    return false
  }
  state.murcottdMigrationStagedCatalogs = live
  return true
}

export type MurcottdMigrationCommitGenerationRuntime = Pick<
  StoreRuntimeState,
  'writeGeneration' | 'lastDurableWriteGeneration' | 'murcottdMigrationCommitWriteGenerations'
>

/** Call right after the commit's `scheduleSave`; `generationBefore` is read just before it. */
export function recordMurcottdMigrationCommitWriteGeneration(
  runtime: MurcottdMigrationCommitGenerationRuntime,
  migration: MurcottdMigrationRequestIdentity,
  generationBefore: number
): void {
  // Suppressed saves never advance generation; only a disk-loaded receipt can prove durability.
  runtime.murcottdMigrationCommitWriteGenerations.set(
    murcottdMigrationStagingKey(migration),
    runtime.writeGeneration > generationBefore ? runtime.writeGeneration : Number.POSITIVE_INFINITY
  )
}

/** Require disk durability before consuming blobs a restart might need to retry. */
export function isMurcottdMigrationCommitDurable(
  runtime: MurcottdMigrationCommitGenerationRuntime,
  migration: MurcottdMigrationRequestIdentity
): boolean {
  const key = murcottdMigrationStagingKey(migration)
  const required = runtime.murcottdMigrationCommitWriteGenerations.get(key)
  if (required === undefined) {
    return true
  }
  if (runtime.lastDurableWriteGeneration < required) {
    return false
  }
  runtime.murcottdMigrationCommitWriteGenerations.delete(key)
  return true
}
