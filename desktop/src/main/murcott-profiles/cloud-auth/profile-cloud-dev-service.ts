import type {
  CreateCloudLinkedMurcottProfileArgs,
  MurcottProfileListState
} from '../../../shared/murcott-profiles/murcott-profiles'
import type { ActiveMurcottProfileState } from '../profile-index-store'
import {
  createCloudLinkedMurcottProfileRecord,
  linkMurcottProfileToCloud
} from './profile-cloud-index'
import { readCloudSession, signInCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { createDevMurcottCloudSession } from './profile-cloud-dev-auth'

type DevCreateProfileResult =
  | {
      status: 'created'
      list: Awaited<ReturnType<typeof createCloudLinkedMurcottProfileRecord>>
    }
  | { status: 'reconnect-required' }

type DevMutationResult =
  | {
      status: 'updated'
      list: MurcottProfileListState
    }
  | { status: 'reconnect-required' }

export function connectDevMurcottCloudProfile(
  active: ActiveMurcottProfileState,
  userDataPath: string
): MurcottProfileListState {
  const session = createDevMurcottCloudSession({ localProfileId: active.profile.id })
  signInCloudSession(active.profile.id, userDataPath, session)
  return linkMurcottProfileToCloud(
    active.profile.id,
    session.cloud,
    userDataPath,
    session.capabilities
  )
}

export async function createDevCloudLinkedMurcottProfile(
  active: ActiveMurcottProfileState,
  userDataPath: string,
  args: CreateCloudLinkedMurcottProfileArgs,
  initialize?: (profileId: string) => void | Promise<void>
): Promise<DevCreateProfileResult> {
  if (readCloudSession(active.profile.id, userDataPath).status !== 'found') {
    return { status: 'reconnect-required' }
  }
  const session = createDevMurcottCloudSession({ orgId: args.orgId })
  const list = await createCloudLinkedMurcottProfileRecord(
    session.cloud,
    { name: args.name, capabilities: session.capabilities },
    userDataPath,
    (profileId) => signInCloudSession(profileId, userDataPath, session),
    initialize
  )
  return { status: 'created', list }
}

export function refreshDevMurcottCloudProfile(
  active: ActiveMurcottProfileState,
  userDataPath: string
): DevMutationResult {
  if (
    !active.profile.cloud ||
    readCloudSession(active.profile.id, userDataPath).status !== 'found'
  ) {
    return { status: 'reconnect-required' }
  }
  const session = createDevMurcottCloudSession({
    localProfileId: active.profile.id,
    cloudProfileId: active.profile.cloud.cloudProfileId,
    orgId: active.profile.cloud.activeOrgId
  })
  signInCloudSession(active.profile.id, userDataPath, session)
  return {
    status: 'updated',
    list: linkMurcottProfileToCloud(
      active.profile.id,
      session.cloud,
      userDataPath,
      session.capabilities
    )
  }
}

export function selectDevMurcottCloudOrg(
  active: ActiveMurcottProfileState,
  userDataPath: string,
  orgId: string
): DevMutationResult {
  if (
    !active.profile.cloud ||
    readCloudSession(active.profile.id, userDataPath).status !== 'found'
  ) {
    return { status: 'reconnect-required' }
  }
  const session = createDevMurcottCloudSession({
    localProfileId: active.profile.id,
    cloudProfileId: active.profile.cloud.cloudProfileId,
    orgId
  })
  signInCloudSession(active.profile.id, userDataPath, session)
  return {
    status: 'updated',
    list: linkMurcottProfileToCloud(
      active.profile.id,
      session.cloud,
      userDataPath,
      session.capabilities
    )
  }
}
