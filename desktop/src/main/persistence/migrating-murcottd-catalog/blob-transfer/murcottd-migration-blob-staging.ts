// The manifest omits blobs; descriptor filenames make staged uploads resumable after restart.
import { readFileSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  MURCOTTD_MIGRATION_BLOB_KINDS,
  assertMurcottdMigrationBlobSet,
  decodeMurcottdMigrationBlobChunk,
  murcottdMigrationBlobIdentity,
  parseMurcottdMigrationBlobDescriptor,
  sameMurcottdMigrationBlob,
  type MurcottdMigrationBlobChunkRequest,
  type MurcottdMigrationBlobChunkResult,
  type MurcottdMigrationBlobDescriptor,
  type MurcottdMigrationBlobKind,
  type MurcottdMigrationBlobUploadState
} from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import type { MurcottdMigrationManifest } from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import { syncDirectoryDurablySync } from '../../../filesystem/durable-file-write'
import {
  appendMurcottdMigrationStagedChunk,
  ensureMurcottdMigrationDirectory,
  inspectMurcottdMigrationFinalFile,
  linkMurcottdMigrationStagedFile,
  murcottdMigrationFileMatches,
  murcottdMigrationStagedFileSize,
  murcottdMigrationStagingDirectory,
  murcottdMigrationStagingKey,
  pruneMurcottdMigrationKeyedDirectories,
  pruneMurcottdMigrationStagingDirectories,
  removeMurcottdMigrationStagingDirectory,
  requireStagedMurcottdMigrationManifest,
  type MurcottdMigrationRequestIdentity
} from './murcottd-migration-staged-file'

const RECEIVED_DIRECTORY = 'received'
const STAGED_BLOB_NAME = /^([^.]+)\.([a-f0-9]{64})\.([1-9][0-9]*)\.part$/

type MurcottdMigrationBlobName = Pick<MurcottdMigrationBlobDescriptor, 'blobKind' | 'key'>

type ReceivedBlobPathResolver = (
  root: string,
  manifest: MurcottdMigrationRequestIdentity,
  descriptor: MurcottdMigrationBlobName
) => string

const receivedDirectoryPath: ReceivedBlobPathResolver = (root, manifest, descriptor) =>
  join(receivedBlobsDirectory(root, manifest), descriptor.blobKind, descriptor.key)

const RECEIVED_BLOB_DESTINATIONS: Record<MurcottdMigrationBlobKind, ReceivedBlobPathResolver> = {
  'terminal-restore-hints': receivedDirectoryPath,
  'shell-history': receivedDirectoryPath,
  'agent-session-records': receivedDirectoryPath,
  'terminal-history': receivedDirectoryPath,
  'automation-run-history': receivedDirectoryPath
}

export function getMurcottdMigrationReceivedBlobPath(
  root: string,
  manifest: MurcottdMigrationRequestIdentity,
  descriptor: MurcottdMigrationBlobName
): string {
  return RECEIVED_BLOB_DESTINATIONS[descriptor.blobKind](root, manifest, descriptor)
}

export function listMurcottdMigrationReceivedBlobNames(
  root: string,
  manifest: MurcottdMigrationRequestIdentity,
  blobKind: MurcottdMigrationBlobKind
): string[] {
  return readDirectory(join(receivedBlobsDirectory(root, manifest), blobKind))
}

export type MurcottdMigrationBlobChunkStaging = {
  stagedManifest: MurcottdMigrationManifest | null
  root: string
  request: MurcottdMigrationBlobChunkRequest
}

export function stageMurcottdMigrationBlobChunk(
  args: MurcottdMigrationBlobChunkStaging
): MurcottdMigrationBlobChunkResult {
  const manifest = requireStagedMurcottdMigrationManifest(
    args.stagedManifest,
    args.request,
    'murcottd_migration_blob_catalog_not_staged'
  )
  const descriptor = parseMurcottdMigrationBlobDescriptor(args.request.blob)
  const bytes = decodeMurcottdMigrationBlobChunk(args.request.bytesBase64)
  const staged = stagedBlobDescriptors(args.root, manifest)
  const existing = staged.find(
    (entry) => murcottdMigrationBlobIdentity(entry) === murcottdMigrationBlobIdentity(descriptor)
  )
  if (existing && !sameMurcottdMigrationBlob(existing, descriptor)) {
    // Replacing staged bytes requires abort and restage.
    throw new Error(`murcottd_migration_blob_descriptor_conflict:${descriptor.blobKind}`)
  }
  if (!existing) {
    assertMurcottdMigrationBlobSet([...staged, descriptor])
  }
  const path = stagedBlobPath(args.root, manifest, descriptor)
  ensureMurcottdMigrationDirectory(dirname(path))
  const receivedBytes = appendMurcottdMigrationStagedChunk({
    channel: 'blob',
    path,
    offset: args.request.offset,
    bytes,
    byteLength: descriptor.byteLength
  })
  return {
    migrationId: args.request.migrationId,
    manifestSha256: args.request.manifestSha256,
    blobKind: descriptor.blobKind,
    key: descriptor.key,
    receivedBytes
  }
}

export function inspectMurcottdMigrationBlobUploads(
  manifest: MurcottdMigrationManifest,
  root: string
): MurcottdMigrationBlobUploadState[] | undefined {
  const uploads = stagedBlobDescriptors(root, manifest).map((descriptor) => ({
    ...descriptor,
    receivedBytes:
      inspectReceivedBlob(root, manifest, descriptor) === 'matching'
        ? descriptor.byteLength
        : murcottdMigrationStagedFileSize(
            stagedBlobPath(root, manifest, descriptor),
            descriptor.byteLength
          )
  }))
  return uploads.length > 0 ? uploads : undefined
}

export function assertMurcottdMigrationBlobsReady(
  manifest: MurcottdMigrationManifest,
  root: string
): void {
  for (const upload of inspectMurcottdMigrationBlobUploads(manifest, root) ?? []) {
    const label = `${upload.blobKind}:${upload.key}`
    const finalStatus = inspectReceivedBlob(root, manifest, upload)
    if (finalStatus === 'conflict') {
      throw new Error(`murcottd_migration_blob_destination_conflict:${label}`)
    }
    if (upload.receivedBytes !== upload.byteLength) {
      throw new Error(`murcottd_migration_blob_incomplete:${label}`)
    }
    if (
      finalStatus !== 'matching' &&
      !murcottdMigrationFileMatches(stagedBlobPath(root, manifest, upload), upload)
    ) {
      throw new Error(`murcottd_migration_blob_digest_mismatch:${label}`)
    }
  }
}

/** Verified staged files; call after assertMurcottdMigrationBlobsReady in the same synchronous turn. */
export function stagedMurcottdMigrationBlobFiles(
  manifest: MurcottdMigrationManifest,
  root: string
): { descriptor: MurcottdMigrationBlobDescriptor; path: string }[] {
  return stagedBlobDescriptors(root, manifest).map((descriptor) => ({
    descriptor,
    path: stagedBlobPath(root, manifest, descriptor)
  }))
}

/** A blob's verified bytes, staged or already moved to received by an earlier commit attempt. */
export function readMurcottdMigrationBlob(
  manifest: MurcottdMigrationManifest,
  root: string,
  descriptor: MurcottdMigrationBlobDescriptor
): Buffer {
  for (const path of [
    stagedBlobPath(root, manifest, descriptor),
    getMurcottdMigrationReceivedBlobPath(root, manifest, descriptor)
  ]) {
    if (murcottdMigrationFileMatches(path, descriptor)) {
      return readFileSync(path)
    }
  }
  throw new Error(`murcottd_migration_blob_incomplete:${descriptor.blobKind}:${descriptor.key}`)
}

/** Reject missing or extra blobs, including leftovers from another capture. */
export function assertMurcottdMigrationBlobSetMatches(
  manifest: MurcottdMigrationManifest,
  root: string,
  expected: readonly MurcottdMigrationBlobDescriptor[]
): void {
  assertMurcottdMigrationBlobSet(expected)
  const wanted = new Map(expected.map((entry) => [murcottdMigrationBlobIdentity(entry), entry]))
  const staged = stagedBlobDescriptors(root, manifest)
  const stagedIds = new Set(staged.map(murcottdMigrationBlobIdentity))
  for (const descriptor of staged) {
    const match = wanted.get(murcottdMigrationBlobIdentity(descriptor))
    if (!match || !sameMurcottdMigrationBlob(match, descriptor)) {
      throw blobSetMismatch(descriptor)
    }
  }
  for (const identity of receivedBlobIdentities(root, manifest)) {
    if (!wanted.has(identity)) {
      throw new Error('murcottd_migration_blob_set_mismatch')
    }
  }
  for (const descriptor of expected) {
    // Previous commit attempts may have moved these bytes to received.
    if (
      !stagedIds.has(murcottdMigrationBlobIdentity(descriptor)) &&
      inspectReceivedBlob(root, manifest, descriptor) !== 'matching'
    ) {
      throw blobSetMismatch(descriptor)
    }
  }
}

/** Call assertMurcottdMigrationBlobsReady in the same synchronous turn so no chunk can change verified bytes. */
export function commitMurcottdMigrationBlobs(
  manifest: MurcottdMigrationManifest,
  root: string
): void {
  const directories = new Set<string>()
  for (const descriptor of stagedBlobDescriptors(root, manifest)) {
    const finalPath = getMurcottdMigrationReceivedBlobPath(root, manifest, descriptor)
    ensureMurcottdMigrationDirectory(dirname(finalPath))
    linkMurcottdMigrationStagedFile({
      stagedPath: stagedBlobPath(root, manifest, descriptor),
      finalPath,
      expected: descriptor,
      conflictError: `murcottd_migration_blob_destination_conflict:${descriptor.blobKind}:${descriptor.key}`
    })
    directories.add(dirname(finalPath))
  }
  for (const directory of directories) {
    syncDirectoryDurablySync(directory)
  }
  removeMurcottdMigrationStagingDirectory(root, manifest)
}

/** Also remove blobs moved by a commit that never landed. */
export function abortMurcottdMigrationBlobs(
  manifest: MurcottdMigrationManifest,
  root: string
): void {
  removeMurcottdMigrationStagingDirectory(root, manifest)
  rmSync(receivedBlobsDirectory(root, manifest), { recursive: true, force: true })
}

export function pruneMurcottdMigrationBlobStaging(
  stagedManifests: readonly MurcottdMigrationManifest[],
  committedMigrations: readonly MurcottdMigrationRequestIdentity[],
  root: string
): void {
  pruneMurcottdMigrationStagingDirectories(root, stagedManifests)
  pruneMurcottdMigrationKeyedDirectories(join(root, RECEIVED_DIRECTORY), [
    ...stagedManifests,
    ...committedMigrations
  ])
}

function blobSetMismatch(descriptor: MurcottdMigrationBlobDescriptor): Error {
  return new Error(`murcottd_migration_blob_set_mismatch:${descriptor.blobKind}:${descriptor.key}`)
}

function receivedBlobIdentities(root: string, manifest: MurcottdMigrationManifest): string[] {
  const received = receivedBlobsDirectory(root, manifest)
  return MURCOTTD_MIGRATION_BLOB_KINDS.flatMap((blobKind) =>
    readDirectory(join(received, blobKind)).map((key) =>
      murcottdMigrationBlobIdentity({ blobKind, key })
    )
  )
}

function stagedBlobDescriptors(
  root: string,
  manifest: MurcottdMigrationManifest
): MurcottdMigrationBlobDescriptor[] {
  const staging = murcottdMigrationStagingDirectory(root, manifest)
  const descriptors: MurcottdMigrationBlobDescriptor[] = []
  for (const blobKind of MURCOTTD_MIGRATION_BLOB_KINDS) {
    for (const name of readDirectory(join(staging, blobKind))) {
      const match = STAGED_BLOB_NAME.exec(name)
      if (!match) {
        continue
      }
      try {
        descriptors.push(
          parseMurcottdMigrationBlobDescriptor({
            blobKind,
            key: match[1],
            sha256: match[2],
            byteLength: Number(match[3])
          })
        )
      } catch {
        // Foreign names cannot belong to the staged set.
      }
    }
  }
  return descriptors
}

function readDirectory(path: string): string[] {
  try {
    return readdirSync(path).sort()
  } catch {
    return []
  }
}

function inspectReceivedBlob(
  root: string,
  manifest: MurcottdMigrationManifest,
  descriptor: MurcottdMigrationBlobDescriptor
): 'absent' | 'matching' | 'conflict' {
  return inspectMurcottdMigrationFinalFile(
    getMurcottdMigrationReceivedBlobPath(root, manifest, descriptor),
    descriptor
  )
}

function receivedBlobsDirectory(root: string, manifest: MurcottdMigrationRequestIdentity): string {
  return join(root, RECEIVED_DIRECTORY, murcottdMigrationStagingKey(manifest))
}

function stagedBlobPath(
  root: string,
  manifest: MurcottdMigrationManifest,
  descriptor: MurcottdMigrationBlobDescriptor
): string {
  return join(
    murcottdMigrationStagingDirectory(root, manifest),
    descriptor.blobKind,
    `${descriptor.key}.${descriptor.sha256}.${descriptor.byteLength}.part`
  )
}
