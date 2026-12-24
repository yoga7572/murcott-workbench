import { getGoverningTeamCapabilities } from '../../../shared/murcott-profiles/murcott-cloud-team-policy'
import type { MurcottCloudCapabilities } from '../../../shared/murcott-profiles/murcott-cloud-capabilities'
import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import type {
  MurcottProfileCloudSummary,
  MurcottProfileListState,
  MurcottProfileSummary
} from '../../../shared/murcott-profiles/murcott-profiles'
import { sanitizeProfileName } from '../profile-index-schema'
import { loadOrCreateProfileIndex, writeProfileIndex } from '../profile-index-store'
import { retainAgentCliLock, hasPendingAgentCliLock } from './profile-agent-cli-lock'
import { getMurcottProfileDirectory, getMurcottProfileIndexPath } from '../profile-storage-paths'
import {
  artifactCloudCleanupNeedsCommit,
  commitArtifactCloudCleanup,
  completeArtifactCloudCleanupIfCommitted,
  prepareArtifactCloudCleanup
} from './profile-artifact-cloud-cleanup'

export type CreateCloudLinkedMurcottProfileRecordResult = MurcottProfileListState & {
  profile: MurcottProfileSummary
}

function profileInitial(name: string): string {
  return (name.match(/[A-Za-z0-9]/)?.[0] ?? 'C').toUpperCase()
}

function withAgentCliLock(
  profileId: string,
  cloud: MurcottProfileCloudSummary,
  caps?: MurcottCloudCapabilities,
  previous?: MurcottProfileCloudSummary
): MurcottProfileCloudSummary {
  const { lastAgentCliLock: _ignored, ...summary } = cloud
  const { userId, cloudProfileId } = summary
  const prior =
    previous?.userId === userId && previous.cloudProfileId === cloudProfileId
      ? previous.lastAgentCliLock
      : undefined
  const team = getGoverningTeamCapabilities(caps)
  if (caps?.refreshedAtSource !== 'server' || (caps.flags.team_settings && !team)) {
    return prior ? { ...summary, lastAgentCliLock: prior } : summary
  }
  const mode = team ? (team.teamPolicy?.agentCliUpdateMode ?? 'unknown') : 'not_governed'
  return { ...summary, lastAgentCliLock: { profileId, userId, cloudProfileId, mode } }
}

function toCloudLinkedProfile(
  profile: MurcottProfileSummary,
  cloud: MurcottProfileCloudSummary,
  now: number
): MurcottProfileSummary {
  return {
    ...profile,
    kind: 'cloud-linked',
    cloud,
    updatedAt: now,
    lastOpenedAt: now
  }
}

function toLocalProfile(profile: MurcottProfileSummary, now: number): MurcottProfileSummary {
  const { cloud: _cloud, ...localProfile } = profile
  return {
    ...localProfile,
    kind: 'local',
    updatedAt: now,
    lastOpenedAt: now
  }
}

function reconcileCurrentArtifactCloudCleanup(
  profileId: string,
  userDataPath: string,
  currentCloud: MurcottProfileCloudSummary | undefined
): void {
  completeArtifactCloudCleanupIfCommitted(profileId, userDataPath, currentCloud)
  if (!artifactCloudCleanupNeedsCommit(profileId, userDataPath, currentCloud)) {
    return
  }
  commitArtifactCloudCleanup(profileId, userDataPath, currentCloud)
  completeArtifactCloudCleanupIfCommitted(profileId, userDataPath, currentCloud)
}

export async function createCloudLinkedMurcottProfileRecord(
  cloud: MurcottProfileCloudSummary,
  args: { name?: string; capabilities?: MurcottCloudCapabilities },
  userDataPath: string,
  saveSession: (profileId: string) => void,
  initialize?: (profileId: string) => void | Promise<void>
): Promise<CreateCloudLinkedMurcottProfileRecordResult> {
  const id = `cloud-${randomUUID()}`
  // The cloud already issued this profile, so a local setup failure must not discard it.
  let initializationFailure: { error: unknown } | undefined
  try {
    await initialize?.(id)
  } catch (error) {
    initializationFailure = { error }
  }
  const index = loadOrCreateProfileIndex(userDataPath)
  const now = Date.now()
  const fallbackName = cloud.activeOrgName ?? cloud.displayName ?? cloud.email
  const name = sanitizeProfileName(args.name, fallbackName)
  const profile: MurcottProfileSummary = {
    id,
    name,
    avatar: {
      kind: 'initials',
      initials: profileInitial(name),
      color: 'neutral'
    },
    kind: 'cloud-linked',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    cloud: withAgentCliLock(id, cloud, args.capabilities)
  }
  const nextIndex = {
    ...index,
    profiles: [...index.profiles, profile]
  }
  mkdirSync(getMurcottProfileDirectory(profile.id, userDataPath), { recursive: true })
  writeProfileIndex(getMurcottProfileIndexPath(userDataPath), nextIndex)
  saveSession(id)
  if (initializationFailure) {
    throw initializationFailure.error
  }
  return {
    activeProfileId: nextIndex.activeProfileId,
    profiles: nextIndex.profiles,
    profile
  }
}

export function linkMurcottProfileToCloud(
  profileId: string,
  cloud: MurcottProfileCloudSummary | undefined,
  userDataPath: string,
  caps?: MurcottCloudCapabilities,
  options?: { recordUnexpectedSignout?: boolean }
): MurcottProfileListState {
  const index = loadOrCreateProfileIndex(userDataPath)
  const current = index.profiles.find((profile) => profile.id === profileId)
  if (!current) {
    throw new Error('unknown_murcott_profile')
  }
  const existing = current.cloud
  const target = cloud ?? existing
  if (!target) {
    return index
  }
  const withLock = withAgentCliLock(profileId, target, caps, existing)
  const recordUnexpectedSignout = !cloud && options?.recordUnexpectedSignout === true
  const existingSignoutEventId = existing?.unexpectedSignoutEventId || undefined
  const linked = recordUnexpectedSignout
    ? { ...withLock, unexpectedSignoutEventId: existingSignoutEventId ?? randomUUID() }
    : withLock
  const indexPath = getMurcottProfileIndexPath(userDataPath)
  if (
    !cloud &&
    (!recordUnexpectedSignout || existingSignoutEventId !== undefined) &&
    linked.lastAgentCliLock?.mode === existing?.lastAgentCliLock?.mode &&
    !hasPendingAgentCliLock(indexPath, profileId)
  ) {
    return index
  }
  let cleanup = false
  if (cloud) {
    reconcileCurrentArtifactCloudCleanup(profileId, userDataPath, existing)
    cleanup =
      artifactCloudCleanupNeedsCommit(profileId, userDataPath, cloud) ||
      Boolean(
        existing &&
        (existing.userId !== cloud.userId ||
          existing.cloudProfileId !== cloud.cloudProfileId ||
          (existing.activeOrgId ?? '') !== (cloud.activeOrgId ?? ''))
      )
    if (cleanup) {
      prepareArtifactCloudCleanup(profileId, userDataPath, cloud)
    }
  }
  const updated = cloud
    ? toCloudLinkedProfile(current, linked, Date.now())
    : { ...current, cloud: linked }
  const profiles = index.profiles.map((profile) => (profile === current ? updated : profile))
  try {
    writeProfileIndex(indexPath, { ...index, profiles })
  } catch (error) {
    if (linked.lastAgentCliLock) {
      retainAgentCliLock(
        indexPath,
        current,
        linked.lastAgentCliLock,
        profileId === index.activeProfileId
      )
    }
    throw error
  }
  if (cleanup) {
    commitArtifactCloudCleanup(profileId, userDataPath, cloud)
    completeArtifactCloudCleanupIfCommitted(profileId, userDataPath, cloud)
  }
  return { activeProfileId: index.activeProfileId, profiles }
}

export function unlinkMurcottProfileFromCloud(
  profileId: string,
  userDataPath: string
): MurcottProfileListState {
  const index = loadOrCreateProfileIndex(userDataPath)
  const currentProfile = index.profiles.find((profile) => profile.id === profileId)
  if (!currentProfile) {
    throw new Error('unknown_murcott_profile')
  }
  reconcileCurrentArtifactCloudCleanup(profileId, userDataPath, currentProfile.cloud)
  const now = Date.now()
  let found = false
  const profiles = index.profiles.map((profile) => {
    if (profile.id !== profileId) {
      return profile
    }
    found = true
    return toLocalProfile(profile, now)
  })
  if (!found) {
    throw new Error('unknown_murcott_profile')
  }
  prepareArtifactCloudCleanup(profileId, userDataPath, undefined)
  const nextIndex = {
    ...index,
    profiles
  }
  writeProfileIndex(getMurcottProfileIndexPath(userDataPath), nextIndex)
  commitArtifactCloudCleanup(profileId, userDataPath, undefined)
  completeArtifactCloudCleanupIfCommitted(profileId, userDataPath, undefined)
  return {
    activeProfileId: nextIndex.activeProfileId,
    profiles: nextIndex.profiles
  }
}
