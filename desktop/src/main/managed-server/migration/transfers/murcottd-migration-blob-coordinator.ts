/** Check every blob kind against destination capabilities before uploading. Resume from staged offsets and confirm lost acknowledgements by re-reading state; never assume delivery or silently omit unsupported data. */
import {
  MURCOTTD_MIGRATION_BLOB_CHUNK_BYTES,
  type MurcottdMigrationBlobChunkRequest,
  type MurcottdMigrationBlobChunkResult,
  type MurcottdMigrationBlobDescriptor,
  assertMurcottdMigrationBlobSet,
  findUnsupportedMigrationBlobKind,
  murcottdMigrationBlobIdentity,
  murcottdMigrationBlobKindUnsupportedBlocker,
  sameMurcottdMigrationBlob
} from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import type {
  MurcottdMigrationCatalogState,
  MurcottdMigrationManifest
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'

export type MurcottdMigrationBlobSource = {
  /** Return the descriptor's exact hashed bytes at offset, up to maxBytes. */
  readChunk: (
    descriptor: MurcottdMigrationBlobDescriptor,
    offset: number,
    maxBytes: number
  ) => Promise<Buffer>
}

export type MurcottdMigrationBlobDestination = {
  readCapabilities: () => Promise<readonly string[]>
  readState: (manifest: MurcottdMigrationManifest) => Promise<MurcottdMigrationCatalogState>
  stageChunk: (
    request: MurcottdMigrationBlobChunkRequest
  ) => Promise<MurcottdMigrationBlobChunkResult>
}

/** Serve exported bytes, refusing any descriptor they were not exported as. */
export function exportedMurcottdMigrationBlobSource(
  blobs: readonly { descriptor: MurcottdMigrationBlobDescriptor; bytes: Buffer }[]
): MurcottdMigrationBlobSource {
  return {
    readChunk: async (descriptor, offset, maxBytes) => {
      const blob = blobs.find((entry) => sameMurcottdMigrationBlob(entry.descriptor, descriptor))
      if (!blob) {
        throw new Error(`murcottd_migration_source_blob_changed:${descriptor.blobKind}`)
      }
      return blob.bytes.subarray(offset, offset + maxBytes)
    }
  }
}

type MurcottdMigrationBlobTransfer = {
  source: MurcottdMigrationBlobSource
  manifest: MurcottdMigrationManifest
  blobs: readonly MurcottdMigrationBlobDescriptor[]
  destination: MurcottdMigrationBlobDestination
}

type StagedCatalogState = Extract<MurcottdMigrationCatalogState, { state: 'staged' }>

export async function transferMurcottdMigrationBlobs(
  transfer: MurcottdMigrationBlobTransfer
): Promise<void> {
  if (transfer.blobs.length === 0) {
    return
  }
  assertMurcottdMigrationBlobSet(transfer.blobs)
  const unsupported = findUnsupportedMigrationBlobKind(
    transfer.blobs,
    await transfer.destination.readCapabilities()
  )
  if (unsupported) {
    throw new Error(murcottdMigrationBlobKindUnsupportedBlocker(unsupported))
  }
  const offsets = receivedOffsets(transfer, await readStagedState(transfer))
  for (const blob of transfer.blobs) {
    let offset = offsets.get(murcottdMigrationBlobIdentity(blob)) ?? 0
    while (offset < blob.byteLength) {
      const bytes = await transfer.source.readChunk(
        blob,
        offset,
        Math.min(MURCOTTD_MIGRATION_BLOB_CHUNK_BYTES, blob.byteLength - offset)
      )
      if (
        bytes.length === 0 ||
        bytes.length > MURCOTTD_MIGRATION_BLOB_CHUNK_BYTES ||
        offset + bytes.length > blob.byteLength
      ) {
        throw new Error(`murcottd_migration_source_blob_changed:${blob.blobKind}`)
      }
      const request: MurcottdMigrationBlobChunkRequest = {
        migrationId: transfer.manifest.migrationId,
        manifestSha256: transfer.manifest.manifestSha256,
        blob: { ...blob },
        offset,
        bytesBase64: bytes.toString('base64')
      }
      offset = await stageChunkWithRecovery(transfer, request, offset + bytes.length)
    }
  }
  assertAllReceived(transfer, await readStagedState(transfer))
}

async function readStagedState(
  transfer: MurcottdMigrationBlobTransfer
): Promise<StagedCatalogState> {
  const state = await transfer.destination.readState(transfer.manifest)
  if (state.state !== 'staged') {
    throw new Error('murcottd_migration_blob_catalog_not_staged')
  }
  return state
}

function receivedOffsets(
  transfer: MurcottdMigrationBlobTransfer,
  state: StagedCatalogState
): Map<string, number> {
  const wanted = new Map(transfer.blobs.map((blob) => [murcottdMigrationBlobIdentity(blob), blob]))
  const offsets = new Map<string, number>()
  for (const upload of state.blobUploads ?? []) {
    const blob = wanted.get(murcottdMigrationBlobIdentity(upload))
    // A reused key with different bytes is another capture; restaging would mix them.
    if (!blob || !sameMurcottdMigrationBlob(blob, upload)) {
      throw new Error(`murcottd_migration_blob_descriptor_conflict:${upload.blobKind}`)
    }
    offsets.set(murcottdMigrationBlobIdentity(upload), upload.receivedBytes)
  }
  return offsets
}

function assertAllReceived(
  transfer: MurcottdMigrationBlobTransfer,
  state: StagedCatalogState
): void {
  const received = receivedOffsets(transfer, state)
  for (const blob of transfer.blobs) {
    if (received.get(murcottdMigrationBlobIdentity(blob)) !== blob.byteLength) {
      throw new Error(`murcottd_migration_blob_transfer_incomplete:${blob.blobKind}`)
    }
  }
}

async function stageChunkWithRecovery(
  transfer: MurcottdMigrationBlobTransfer,
  request: MurcottdMigrationBlobChunkRequest,
  expectedOffset: number
): Promise<number> {
  try {
    const result = await transfer.destination.stageChunk(request)
    if (result.receivedBytes !== expectedOffset) {
      throw new Error('murcottd_migration_blob_ack_invalid')
    }
    return result.receivedBytes
  } catch (error) {
    try {
      const observed = await transfer.destination.readState(transfer.manifest)
      const received =
        observed.state === 'staged'
          ? observed.blobUploads?.find(
              (entry) =>
                murcottdMigrationBlobIdentity(entry) === murcottdMigrationBlobIdentity(request.blob)
            )?.receivedBytes
          : undefined
      if (received === expectedOffset) {
        return received
      }
    } catch {
      // Unverifiable chunks retain the original failure.
    }
    throw error
  }
}
