import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { MurcottdMigrationManifest } from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import {
  decodeMurcottdMigrationSnapshotChunk,
  type MurcottdMigrationSnapshotChunkRequest,
  type MurcottdMigrationSnapshotChunkResult,
  type MurcottdMigrationSnapshotUploadState,
  type MurcottdMigrationTerminalScrollbackSnapshot
} from '../../../../shared/murcottd-migration/murcottd-migration-scrollback'
import { syncDirectoryDurablySync } from '../../../filesystem/durable-file-write'
import {
  getTerminalScrollbackSnapshotPath,
  getTerminalScrollbackSnapshotRoot,
  type TerminalScrollbackSnapshotStorage
} from '../../../pty/scrollback/terminal-scrollback-snapshots'
import {
  appendMurcottdMigrationStagedChunk,
  ensureMurcottdMigrationDirectory,
  inspectMurcottdMigrationFinalFile,
  linkMurcottdMigrationStagedFile,
  murcottdMigrationFileMatches,
  murcottdMigrationStagedFileSize,
  murcottdMigrationStagingDirectory,
  pruneMurcottdMigrationStagingDirectories,
  removeMurcottdMigrationStagingDirectory,
  requireStagedMurcottdMigrationManifest
} from '../blob-transfer/murcottd-migration-staged-file'

/** Only the staged manifest's snapshots may receive chunks; retried ranges must match. */
export function stageMurcottdMigrationSnapshotChunk(args: {
  stagedManifest: MurcottdMigrationManifest | null
  storage: TerminalScrollbackSnapshotStorage
  request: MurcottdMigrationSnapshotChunkRequest
}): MurcottdMigrationSnapshotChunkResult {
  const manifest = requireStagedMurcottdMigrationManifest(
    args.stagedManifest,
    args.request,
    'murcottd_migration_snapshot_catalog_not_staged'
  )
  const descriptor = requireDescriptor(manifest, args.request.ref)
  const bytes = decodeMurcottdMigrationSnapshotChunk(args.request.bytesBase64)
  ensureMurcottdMigrationDirectory(stagingDirectory(args.storage, manifest))
  const acknowledgedOffset = appendMurcottdMigrationStagedChunk({
    channel: 'snapshot',
    path: stagedSnapshotPath(args.storage, manifest, descriptor),
    offset: args.request.offset,
    bytes,
    byteLength: descriptor.byteLength
  })
  return {
    migrationId: args.request.migrationId,
    manifestSha256: args.request.manifestSha256,
    ref: args.request.ref,
    acknowledgedOffset
  }
}

export function inspectMurcottdMigrationSnapshotUploads(
  manifest: MurcottdMigrationManifest,
  storage: TerminalScrollbackSnapshotStorage
): MurcottdMigrationSnapshotUploadState[] | undefined {
  const snapshots = manifest.payload.dormantState?.terminalScrollbackSnapshots ?? []
  if (snapshots.length === 0) {
    return undefined
  }
  return snapshots.map((descriptor) => ({
    ...descriptor,
    receivedBytes:
      inspectFinalSnapshot(storage, descriptor) === 'matching'
        ? descriptor.byteLength
        : murcottdMigrationStagedFileSize(
            stagedSnapshotPath(storage, manifest, descriptor),
            descriptor.byteLength
          )
  }))
}

export function assertMurcottdMigrationSnapshotsReady(
  manifest: MurcottdMigrationManifest,
  storage: TerminalScrollbackSnapshotStorage
): void {
  for (const upload of inspectMurcottdMigrationSnapshotUploads(manifest, storage) ?? []) {
    const finalStatus = inspectFinalSnapshot(storage, upload)
    if (finalStatus === 'conflict') {
      throw new Error(`murcottd_migration_snapshot_destination_conflict:${upload.ref}`)
    }
    if (upload.receivedBytes !== upload.byteLength) {
      throw new Error(`murcottd_migration_snapshot_incomplete:${upload.ref}`)
    }
    const path =
      finalStatus === 'matching'
        ? getTerminalScrollbackSnapshotPath(upload.ref, storage)
        : stagedSnapshotPath(storage, manifest, upload)
    if (!path || !murcottdMigrationFileMatches(path, upload)) {
      throw new Error(`murcottd_migration_snapshot_digest_mismatch:${upload.ref}`)
    }
  }
}

export function commitMurcottdMigrationSnapshots(
  manifest: MurcottdMigrationManifest,
  storage: TerminalScrollbackSnapshotStorage
): void {
  const snapshots = manifest.payload.dormantState?.terminalScrollbackSnapshots ?? []
  assertMurcottdMigrationSnapshotsReady(manifest, storage)
  const root = getTerminalScrollbackSnapshotRoot(storage)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  for (const descriptor of snapshots) {
    const finalPath = getTerminalScrollbackSnapshotPath(descriptor.ref, storage)
    if (!finalPath) {
      throw new Error('murcottd_migration_snapshot_ref_invalid')
    }
    linkMurcottdMigrationStagedFile({
      stagedPath: stagedSnapshotPath(storage, manifest, descriptor),
      finalPath,
      expected: descriptor,
      conflictError: `murcottd_migration_snapshot_destination_conflict:${descriptor.ref}`
    })
  }
  syncDirectoryDurablySync(root)
  removeMurcottdMigrationStagingDirectory(root, manifest)
}

export function abortMurcottdMigrationSnapshots(
  manifest: MurcottdMigrationManifest,
  storage: TerminalScrollbackSnapshotStorage
): void {
  removeMurcottdMigrationStagingDirectory(getTerminalScrollbackSnapshotRoot(storage), manifest)
}

export function pruneMurcottdMigrationSnapshotStaging(
  stagedManifests: readonly MurcottdMigrationManifest[],
  storage: TerminalScrollbackSnapshotStorage
): void {
  pruneMurcottdMigrationStagingDirectories(
    getTerminalScrollbackSnapshotRoot(storage),
    stagedManifests
  )
}

function requireDescriptor(
  manifest: MurcottdMigrationManifest,
  ref: string
): MurcottdMigrationTerminalScrollbackSnapshot {
  const descriptor = manifest.payload.dormantState?.terminalScrollbackSnapshots?.find(
    (entry) => entry.ref === ref
  )
  if (!descriptor) {
    throw new Error('murcottd_migration_snapshot_unknown')
  }
  return descriptor
}

function inspectFinalSnapshot(
  storage: TerminalScrollbackSnapshotStorage,
  descriptor: MurcottdMigrationTerminalScrollbackSnapshot
): 'absent' | 'matching' | 'conflict' {
  return inspectMurcottdMigrationFinalFile(
    getTerminalScrollbackSnapshotPath(descriptor.ref, storage),
    descriptor
  )
}

function stagingDirectory(
  storage: TerminalScrollbackSnapshotStorage,
  manifest: MurcottdMigrationManifest
): string {
  return murcottdMigrationStagingDirectory(getTerminalScrollbackSnapshotRoot(storage), manifest)
}

function stagedSnapshotPath(
  storage: TerminalScrollbackSnapshotStorage,
  manifest: MurcottdMigrationManifest,
  descriptor: MurcottdMigrationTerminalScrollbackSnapshot
): string {
  return join(stagingDirectory(storage, manifest), `${descriptor.ref}.${descriptor.sha256}.part`)
}
