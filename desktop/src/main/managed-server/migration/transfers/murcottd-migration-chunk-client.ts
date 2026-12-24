import { parseMurcottdMigrationSnapshotChunkResult } from '../../../../shared/murcottd-migration/murcottd-migration-scrollback'
import type {
  MurcottdMigrationSnapshotChunkRequest,
  MurcottdMigrationSnapshotChunkResult
} from '../../../../shared/murcottd-migration/murcottd-migration-scrollback'

import {
  findUnsupportedMigrationBlobKind,
  murcottdMigrationBlobKindUnsupportedBlocker,
  parseMurcottdMigrationBlobChunkResult
} from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'

import type {
  MurcottdMigrationBlobChunkRequest,
  MurcottdMigrationBlobChunkResult
} from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'

import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import type { CatalogRequestOptions } from '../catalog/murcottd-migration-request'
import { sendSupportedMigrationRequest } from '../catalog/murcottd-migration-request'

export async function stageRemoteMurcottdMigrationSnapshotChunk(
  pairingCode: string,
  request: MurcottdMigrationSnapshotChunkRequest,
  options: CatalogRequestOptions = {}
): Promise<MurcottdMigrationSnapshotChunkResult> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('murcottd_migration_pairing_code_invalid')
  }
  const response = await sendSupportedMigrationRequest(
    pairing,
    'murcottd.migration.stageSnapshotChunk',
    request,
    options
  )
  if (!response.ok) {
    throw new Error(`murcottd_migration_snapshot_failed:${response.error.message}`)
  }
  return parseMurcottdMigrationSnapshotChunkResult(response.result, request)
}

export async function stageRemoteMurcottdMigrationBlobChunk(
  pairingCode: string,
  request: MurcottdMigrationBlobChunkRequest,
  options: CatalogRequestOptions = {}
): Promise<MurcottdMigrationBlobChunkResult> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('murcottd_migration_pairing_code_invalid')
  }
  const response = await sendSupportedMigrationRequest(
    pairing,
    'murcottd.migration.stageBlobChunk',
    request,
    options,
    false,
    null,
    // Recheck every request so a downgraded destination cannot stage an unsupported blob kind.
    (capabilities) => {
      const unsupported = findUnsupportedMigrationBlobKind([request.blob], capabilities)
      if (unsupported) {
        throw new Error(murcottdMigrationBlobKindUnsupportedBlocker(unsupported))
      }
    }
  )
  if (!response.ok) {
    throw new Error(`murcottd_migration_blob_failed:${response.error.message}`)
  }
  return parseMurcottdMigrationBlobChunkResult(response.result, request)
}
