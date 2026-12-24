/** Keep source authority until durable destination commit. Verify the fenced export before stage/commit; resolve lost replies by catalog reads and persist journal transitions before returning. Never release a committed destination. */
import type {
  MurcottdMigrationCatalogAbortResult,
  MurcottdMigrationCatalogReference,
  MurcottdMigrationCatalogReferenceAbortResult,
  MurcottdMigrationCatalogState,
  MurcottdMigrationManifest
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type {
  MurcottdMigrationSnapshotChunkRequest,
  MurcottdMigrationSnapshotChunkResult
} from '../../../../shared/murcottd-migration/murcottd-migration-scrollback'
import type {
  MurcottdMigrationBlobChunkRequest,
  MurcottdMigrationBlobChunkResult
} from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import type {
  MurcottdMigrationSourceCutover,
  MurcottdMigrationSourceCutoverPhase
} from '../../../../shared/murcottd-migration/murcottd-migration-source-cutover'
import { resolveDurableMurcottdCatalogMutation } from './murcottd-catalog-durable-mutation'
import { MURCOTTD_MIGRATION_DESTINATION_UNSUPPORTED } from '../catalog/murcottd-migration-request'
import { murcottdMigrationRequestFits } from '../catalog/murcottd-migration-request-budget'
import { computeMurcottdMigrationManifestSha256 } from '../../../murcottd/migration/murcottd-migration-manifest-digest'
import {
  listMurcottdMigrationSourceCutovers,
  writeMurcottdMigrationSourceCutover
} from '../../../persistence/migrating-murcottd-catalog/cutover-journals/murcottd-migration-cutover-journal'
import type { MurcottdMigrationSourceCutoverPort } from './murcottd-migration-source'
import {
  transferMurcottdMigrationSnapshots,
  type MurcottdMigrationSnapshotSource
} from '../transfers/murcottd-migration-snapshot-coordinator'
import {
  exportedMurcottdMigrationBlobSource,
  transferMurcottdMigrationBlobs
} from '../transfers/murcottd-migration-blob-coordinator'
import type { MurcottdMigrationExportedBlob } from '../../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-migration-manifest-export'
import type { MurcottdMigrationPreflightStore } from '../../../ssh/targets/ssh-target-murcottd-preflight'
import { sshRelayMigrationCutoverPort } from '../../../ssh/migration-source/murcottd-migration-ssh-relay-source'
import type { SshTargetMurcottdClaims } from '../../../ssh/targets/ssh-target-murcottd-claims'

export type MurcottdMigrationDestinationCatalog = {
  readState: (manifest: MurcottdMigrationManifest) => Promise<MurcottdMigrationCatalogState>
  stage: (manifest: MurcottdMigrationManifest) => Promise<MurcottdMigrationCatalogState>
  commit: (manifest: MurcottdMigrationManifest) => Promise<MurcottdMigrationCatalogState>
  abort: (manifest: MurcottdMigrationManifest) => Promise<MurcottdMigrationCatalogAbortResult>
  /** Use identity-only abort when the journal's full manifest cannot fit a request. */
  abortByReference: (
    manifest: MurcottdMigrationCatalogReference
  ) => Promise<MurcottdMigrationCatalogReferenceAbortResult>
  stageChunk: (
    request: MurcottdMigrationSnapshotChunkRequest
  ) => Promise<MurcottdMigrationSnapshotChunkResult>
  /** Read fresh before blobs are sent: each blob kind needs its own capability. */
  readCapabilities: () => Promise<readonly string[]>
  stageBlobChunk: (
    request: MurcottdMigrationBlobChunkRequest
  ) => Promise<MurcottdMigrationBlobChunkResult>
}

export type MurcottdMigrationCutoverContext = {
  userDataPath: string
  store: MurcottdMigrationPreflightStore & MurcottdMigrationSnapshotSource
  claims: SshTargetMurcottdClaims
  destination: MurcottdMigrationDestinationCatalog
  /** Rebuild copied stores for each check so concurrent edits remain visible. */
  freshSource?: () => MurcottdMigrationPreflightStore
  /** The fenced source; defaults to the relay-era SSH target the journal names. */
  source?: MurcottdMigrationSourceCutoverPort
  now?: () => Date
}

function cutoverSource(
  context: MurcottdMigrationCutoverContext
): MurcottdMigrationSourceCutoverPort {
  return context.source ?? sshRelayMigrationCutoverPort(context)
}

export async function stageMurcottdMigrationDestination(
  context: MurcottdMigrationCutoverContext,
  migrationId: string
): Promise<MurcottdMigrationSourceCutover> {
  let cutover = requireCutover(context.userDataPath, migrationId)
  if (cutover.phase === 'destination-committed' || cutover.phase === 'source-retired') {
    return cutover
  }
  const blobs = assertSourceUnchanged(context, cutover)
  const { destination } = context
  const read = await destination.readState(cutover.manifest)
  const state =
    read.state === 'committed'
      ? await confirmDurableCommit(destination, cutover.manifest)
      : await resolveDurableMurcottdCatalogMutation(
          () => destination.stage(cutover.manifest),
          () => destination.readState(cutover.manifest),
          (observed) => observed.state !== 'absent'
        )
  cutover = recordObservedState(context, cutover, state)
  if (state.state === 'staged') {
    await transferMurcottdMigrationSnapshots({
      source: context.store,
      manifest: cutover.manifest,
      state,
      destination: { readState: destination.readState, stageChunk: destination.stageChunk }
    })
    await transferMurcottdMigrationBlobs({
      source: exportedMurcottdMigrationBlobSource(blobs),
      manifest: cutover.manifest,
      blobs: blobs.map((blob) => blob.descriptor),
      destination: {
        readCapabilities: destination.readCapabilities,
        readState: destination.readState,
        stageChunk: destination.stageBlobChunk
      }
    })
  }
  return cutover
}

export async function commitMurcottdMigrationDestination(
  context: MurcottdMigrationCutoverContext,
  migrationId: string
): Promise<MurcottdMigrationSourceCutover> {
  const staged = await stageMurcottdMigrationDestination(context, migrationId)
  if (staged.phase !== 'destination-staged') {
    return staged
  }
  assertSourceUnchanged(context, staged)
  const { destination } = context
  // A lost commit reply may hide success; catalog read decides the next step.
  const state = await resolveDurableMurcottdCatalogMutation(
    () => destination.commit(staged.manifest),
    () => destination.readState(staged.manifest),
    (observed) => observed.state === 'committed'
  )
  if (state.state !== 'committed') {
    throw new Error(`murcottd_migration_commit_not_committed:${state.state}`)
  }
  return recordObservedState(context, staged, state)
}

export type MurcottdMigrationAbortResult =
  | { outcome: 'released'; evidence: 'catalog-absent' | 'destination-unsupported' }
  | { outcome: 'refused'; code: string; reason: string }

/** Release only on proven destination absence; default drops journal/fence, while delta moves retain the fence. */
export async function abortMurcottdMigrationCutover(
  context: MurcottdMigrationCutoverContext,
  migrationId: string,
  release: (cutover: MurcottdMigrationSourceCutover) => Promise<void> = (cutover) =>
    cutoverSource(context).releaseFence(cutover)
): Promise<MurcottdMigrationAbortResult> {
  const cutover = requireCutover(context.userDataPath, migrationId)
  if (cutover.phase === 'destination-committed' || cutover.phase === 'source-retired') {
    return committedRefusal()
  }
  const { destination } = context
  // Older journals can hold oversized manifests, and rolled-back builds drop unknown fields from newer manifests;
  // identity-only abort must still release them.
  if (
    !murcottdMigrationRequestFits({ manifest: cutover.manifest }) ||
    !manifestDigestMatches(cutover.manifest)
  ) {
    const aborted = await destination.abortByReference(cutover.manifest)
    if (aborted.state === 'committed') {
      return committedRefusal()
    }
    await release(cutover)
    return { outcome: 'released', evidence: 'catalog-absent' }
  }
  let state: MurcottdMigrationCatalogState
  try {
    state = await destination.readState(cutover.manifest)
  } catch (error) {
    // Unsupported proves absence only before any stage could have landed.
    if (isDestinationUnsupported(error) && cutover.phase === 'source-fenced') {
      await release(cutover)
      return { outcome: 'released', evidence: 'destination-unsupported' }
    }
    throw error
  }
  if (state.state !== 'committed') {
    state = await abortWithRecovery(destination, cutover.manifest)
  }
  if (state.state === 'committed') {
    recordObservedState(context, cutover, await confirmDurableCommit(destination, cutover.manifest))
    return committedRefusal()
  }
  if (state.state !== 'absent') {
    throw new Error(`murcottd_migration_abort_not_absent:${state.state}`)
  }
  await release(cutover)
  return { outcome: 'released', evidence: 'catalog-absent' }
}

/** Committed reads may be unflushed memory; require the idempotent commit acknowledgement to prove durability. */
export async function confirmDurableCommit(
  destination: MurcottdMigrationDestinationCatalog,
  manifest: MurcottdMigrationManifest
): Promise<MurcottdMigrationCatalogState> {
  const state = await destination.commit(manifest)
  if (state.state !== 'committed') {
    throw new Error(`murcottd_migration_commit_not_committed:${state.state}`)
  }
  return state
}

function assertSourceUnchanged(
  context: MurcottdMigrationCutoverContext,
  cutover: MurcottdMigrationSourceCutover
): MurcottdMigrationExportedBlob[] {
  return cutoverSource(context).verifyFence(cutover)
}

/** Persist observed state before returning. */
function recordObservedState(
  context: MurcottdMigrationCutoverContext,
  cutover: MurcottdMigrationSourceCutover,
  state: MurcottdMigrationCatalogState
): MurcottdMigrationSourceCutover {
  if (state.state === 'absent') {
    throw new Error('murcottd_migration_destination_catalog_absent')
  }
  if (
    state.migrationId !== cutover.migrationId ||
    state.manifestSha256 !== cutover.manifestSha256
  ) {
    throw new Error('murcottd_migration_destination_state_mismatch')
  }
  if (
    state.state === 'committed' &&
    (state.receipt.migrationId !== cutover.migrationId ||
      state.receipt.manifestSha256 !== cutover.manifestSha256)
  ) {
    throw new Error('murcottd_migration_destination_receipt_mismatch')
  }
  const phase: MurcottdMigrationSourceCutoverPhase =
    state.state === 'committed' ? 'destination-committed' : 'destination-staged'
  if (phase === cutover.phase) {
    return cutover
  }
  if (cutover.phase === 'destination-committed' || cutover.phase === 'source-retired') {
    // Never regress a proven commit.
    return cutover
  }
  const next: MurcottdMigrationSourceCutover = {
    ...cutover,
    phase,
    updatedAt: (context.now ?? (() => new Date()))().toISOString()
  }
  writeMurcottdMigrationSourceCutover(context.userDataPath, next)
  return next
}

/** Aborts staging; a failed abort is decided by a re-read, never assumed. */
export async function abortWithRecovery(
  destination: MurcottdMigrationDestinationCatalog,
  manifest: MurcottdMigrationManifest
): Promise<MurcottdMigrationCatalogState> {
  try {
    return await destination.abort(manifest)
  } catch (abortError) {
    try {
      const observed = await destination.readState(manifest)
      if (observed.state === 'committed') {
        return observed
      }
      if (observed.state === 'absent') {
        // Absent reads may predate flush; repeat abort to prove durable absence.
        return await destination.abort(manifest)
      }
    } catch {
      // Keep the original failure and fence while abort remains unverifiable.
    }
    throw abortError
  }
}

function requireCutover(userDataPath: string, migrationId: string): MurcottdMigrationSourceCutover {
  const cutover = listMurcottdMigrationSourceCutovers(userDataPath).find(
    (entry) => entry.migrationId === migrationId
  )
  if (!cutover) {
    throw new Error('murcottd_migration_source_cutover_not_found')
  }
  return cutover
}

function committedRefusal(): MurcottdMigrationAbortResult {
  return {
    outcome: 'refused',
    code: 'murcottd_migration_committed_source_cannot_be_released',
    reason: 'This host’s Murcott server already holds this migration; it can only move forward.'
  }
}

function manifestDigestMatches(manifest: MurcottdMigrationManifest): boolean {
  const { manifestSha256, ...unsigned } = manifest
  return computeMurcottdMigrationManifestSha256(unsigned) === manifestSha256
}

function isDestinationUnsupported(error: unknown): boolean {
  return error instanceof Error && error.message === MURCOTTD_MIGRATION_DESTINATION_UNSUPPORTED
}
