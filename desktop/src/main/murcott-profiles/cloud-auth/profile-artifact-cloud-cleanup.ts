import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type {
  MurcottProfileCloudSummary,
  MurcottProfileSummary
} from '../../../shared/murcott-profiles/murcott-profiles'
import {
  bestEffortFsyncDirectorySync,
  writeDurableSecureJsonFile
} from '../../../shared/secure-storage/secure-file'
import { clearArtifactCreateIntents } from '../../artifacts/artifact-create-intent-store'
import { clearArtifactShareRecords } from '../../artifacts/artifact-share-record-store'
import { getMurcottProfileDirectory } from '../profile-storage-paths'

type ArtifactCloudCleanupMarker = {
  version: 1
  phase: 'prepared' | 'committed'
  targetIdentity: string
}

function cleanupMarkerPath(profileId: string, userDataPath: string): string {
  return join(getMurcottProfileDirectory(profileId, userDataPath), 'artifact-cloud-cleanup.json')
}

export function artifactCloudIdentity(cloud: MurcottProfileCloudSummary | undefined): string {
  return cloud
    ? JSON.stringify([cloud.userId, cloud.cloudProfileId, cloud.activeOrgId ?? ''])
    : 'local'
}

export function prepareArtifactCloudCleanup(
  profileId: string,
  userDataPath: string,
  targetCloud: MurcottProfileCloudSummary | undefined
): void {
  writeDurableSecureJsonFile(cleanupMarkerPath(profileId, userDataPath), {
    version: 1,
    phase: 'prepared',
    targetIdentity: artifactCloudIdentity(targetCloud)
  } satisfies ArtifactCloudCleanupMarker)
}

function readCleanupMarker(
  profileId: string,
  userDataPath: string
): ArtifactCloudCleanupMarker | null {
  const path = cleanupMarkerPath(profileId, userDataPath)
  if (!existsSync(path)) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error('Artifact cloud cleanup marker could not be read safely.', { cause: error })
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    (parsed as Partial<ArtifactCloudCleanupMarker>).version !== 1 ||
    !['prepared', 'committed'].includes(
      (parsed as Partial<ArtifactCloudCleanupMarker>).phase ?? ''
    ) ||
    typeof (parsed as Partial<ArtifactCloudCleanupMarker>).targetIdentity !== 'string'
  ) {
    throw new Error('Artifact cloud cleanup marker has an unsupported format.')
  }
  return parsed as ArtifactCloudCleanupMarker
}

export function artifactCloudCleanupNeedsCommit(
  profileId: string,
  userDataPath: string,
  targetCloud: MurcottProfileCloudSummary | undefined
): boolean {
  const marker = readCleanupMarker(profileId, userDataPath)
  return (
    marker?.phase === 'prepared' && marker.targetIdentity === artifactCloudIdentity(targetCloud)
  )
}

export function commitArtifactCloudCleanup(
  profileId: string,
  userDataPath: string,
  targetCloud: MurcottProfileCloudSummary | undefined
): void {
  const targetIdentity = artifactCloudIdentity(targetCloud)
  const marker = readCleanupMarker(profileId, userDataPath)
  if (marker?.phase !== 'prepared' || marker.targetIdentity !== targetIdentity) {
    throw new Error('Artifact cloud cleanup marker does not match the profile transition.')
  }
  writeDurableSecureJsonFile(cleanupMarkerPath(profileId, userDataPath), {
    version: 1,
    phase: 'committed',
    targetIdentity
  } satisfies ArtifactCloudCleanupMarker)
}

export function completeArtifactCloudCleanupIfCommitted(
  profileId: string,
  userDataPath: string,
  currentCloud: MurcottProfileCloudSummary | undefined
): void {
  const marker = readCleanupMarker(profileId, userDataPath)
  if (
    marker?.phase !== 'committed' ||
    marker.targetIdentity !== artifactCloudIdentity(currentCloud)
  ) {
    return
  }
  clearArtifactCreateIntents(profileId, userDataPath)
  clearArtifactShareRecords(profileId, userDataPath)
  rmSync(cleanupMarkerPath(profileId, userDataPath), { force: true })
  bestEffortFsyncDirectorySync(getMurcottProfileDirectory(profileId, userDataPath))
}

function assertArtifactCloudCleanupReady(
  profileId: string,
  userDataPath: string,
  currentCloud: MurcottProfileCloudSummary | undefined
): void {
  const marker = readCleanupMarker(profileId, userDataPath)
  if (
    marker?.phase === 'prepared' &&
    marker.targetIdentity === artifactCloudIdentity(currentCloud)
  ) {
    throw new Error('The Murcott profile transition must be retried before publishing artifacts.')
  }
}

export function prepareArtifactCloudUse(
  profile: Pick<MurcottProfileSummary, 'id' | 'cloud'>,
  userDataPath: string
): void {
  completeArtifactCloudCleanupIfCommitted(profile.id, userDataPath, profile.cloud)
  assertArtifactCloudCleanupReady(profile.id, userDataPath, profile.cloud)
}
