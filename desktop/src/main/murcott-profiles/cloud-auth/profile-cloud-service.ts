import type {
  ConnectCurrentMurcottProfileResult,
  CreateCloudLinkedMurcottProfileArgs,
  CreateCloudLinkedMurcottProfileResult,
  MurcottProfileAuthStatus,
  SelectMurcottProfileOrgResult,
  SignOutCurrentMurcottProfileResult
} from '../../../shared/murcott-profiles/murcott-profiles'
import { ensureActiveMurcottProfile } from '../profile-index-store'
import {
  getMurcottCloudAuthConfig,
  isMurcottCloudDevAuthEnabled
} from './profile-cloud-auth-config'
import {
  invalidateCloudSessionChanges,
  readCloudSession,
  signInCloudSession,
  signOutCloudSession
} from '../cloud-session/profile-cloud-session-owner'
import {
  createMurcottCloudProfile,
  exchangeMurcottCloudAuthCode,
  revokeMurcottCloudSession
} from './profile-cloud-client'
import { cloudSignInFailure } from './profile-cloud-request-error'
import { beginMurcottCloudPkceFlow, type MurcottCloudBrowserReturn } from './profile-cloud-pkce'
import { murcottCloudCallbackOutcomeOf } from './profile-cloud-callback-page'
import {
  createCloudLinkedMurcottProfileRecord,
  unlinkMurcottProfileFromCloud
} from './profile-cloud-index'
import { runWithFreshMurcottCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import {
  connectDevMurcottCloudProfile,
  createDevCloudLinkedMurcottProfile,
  selectDevMurcottCloudOrg
} from './profile-cloud-dev-service'
import { leaveAccount } from '../../phone-account-access/leave-account'
import { getMurcottProfileAuthStatusFromProfile } from './profile-cloud-auth-status'
import { selectCloudOrg } from '../cloud-org/profile-cloud-org-selection'
import {
  endMurcottCloudSignInProgress,
  setMurcottCloudSignInLink,
  startMurcottCloudSignInProgress
} from './profile-cloud-sign-in-progress'
import { clearRelayRegionPreferenceCache } from '../../runtime/mobile-cloud-relay/region-selection/relay-region-preference'

import './profile-cloud-capability-refresh'
import {
  commitExchangedCloudSession,
  type CloudSessionCommitGuards
} from '../cloud-session/profile-cloud-session-commit'
import * as connectAttempts from './profile-cloud-connect-attempts'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'

function invalidateOutstandingCloudConnectAttempts(): number {
  const epoch = connectAttempts.supersedeCloudConnectAttempts()
  endMurcottCloudSignInProgress()
  return epoch
}

export function getCurrentMurcottProfileAuthStatus(userDataPath: string): MurcottProfileAuthStatus {
  return getMurcottProfileAuthStatusFromProfile(
    ensureActiveMurcottProfile(userDataPath),
    userDataPath
  )
}

export async function connectCurrentMurcottProfile(
  userDataPath: string,
  openBrowser: (url: string) => Promise<void>,
  mayCommit?: CloudSessionCommitGuards['mayCommit']
): Promise<ConnectCurrentMurcottProfileResult> {
  const active = ensureActiveMurcottProfile(userDataPath)
  if (isMurcottCloudDevAuthEnabled()) {
    const list = connectDevMurcottCloudProfile(active, userDataPath)
    return {
      status: 'connected',
      auth: getCurrentMurcottProfileAuthStatus(userDataPath),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles
    }
  }

  const configState = getMurcottCloudAuthConfig()
  if (!configState.configured) {
    return {
      status: 'unconfigured',
      auth: getMurcottProfileAuthStatusFromProfile(active, userDataPath)
    }
  }

  const attempt = connectAttempts.beginCloudConnectAttempt()
  const browserWait = new AbortController()
  startMurcottCloudSignInProgress(attempt, () => browserWait.abort())
  let respondToBrowser: MurcottCloudBrowserReturn['respond'] | undefined
  const finish = (
    result: ConnectCurrentMurcottProfileResult
  ): ConnectCurrentMurcottProfileResult => {
    respondToBrowser?.(murcottCloudCallbackOutcomeOf(result))
    return result
  }
  try {
    const code = await beginMurcottCloudPkceFlow(configState.config, active.profile.id, {
      openBrowser,
      signal: browserWait.signal,
      onAuthorizeUrl: (link) => setMurcottCloudSignInLink(attempt, link)
    })
    respondToBrowser = code.respond
    // The browser came back, so its link is spent.
    setMurcottCloudSignInLink(attempt, null)
    if (connectAttempts.isCloudConnectAttemptSuperseded(attempt)) {
      return finish({ status: 'cancelled', auth: getCurrentMurcottProfileAuthStatus(userDataPath) })
    }
    const exchange = await exchangeMurcottCloudAuthCode(configState.config, {
      ...code,
      localProfileId: active.profile.id,
      // Created if missing: a first sign-in may come before anything else wrote it.
      machineId: await loadOrCreateHostInstallationId(userDataPath).catch(() => null)
    })
    const outcome = await commitExchangedCloudSession({
      config: configState.config,
      profileId: active.profile.id,
      userDataPath,
      attempt,
      exchange,
      guards: { mayCommit }
    })
    if (outcome.status === 'cancelled') {
      return finish({ status: 'cancelled', auth: getCurrentMurcottProfileAuthStatus(userDataPath) })
    }
    if (outcome.status === 'refused') {
      // The refusal's English, and its code when it has one.
      return finish({
        ...outcome,
        status: 'failed',
        auth: getCurrentMurcottProfileAuthStatus(userDataPath)
      })
    }
    return finish({
      status: 'connected',
      auth: getCurrentMurcottProfileAuthStatus(userDataPath),
      activeProfileId: outcome.list.activeProfileId,
      profiles: outcome.list.profiles
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (
      message === 'murcott_cloud_auth_timeout' &&
      connectAttempts.isNewestCloudConnectAttempt(attempt)
    ) {
      return finish({ status: 'timed-out', auth: getCurrentMurcottProfileAuthStatus(userDataPath) })
    }
    if (
      message === 'murcott_cloud_auth_timeout' ||
      message === 'murcott_cloud_auth_denied' ||
      message === 'murcott_cloud_auth_cancelled'
    ) {
      return finish({ status: 'cancelled', auth: getCurrentMurcottProfileAuthStatus(userDataPath) })
    }
    return finish({
      status: 'failed',
      auth: getCurrentMurcottProfileAuthStatus(userDataPath),
      ...cloudSignInFailure(error, message)
    })
  } finally {
    endMurcottCloudSignInProgress(attempt)
  }
}

export async function signOutCurrentMurcottProfile(
  userDataPath: string
): Promise<SignOutCurrentMurcottProfileResult> {
  // Pending browser sign-ins must not relink after explicit sign-out.
  const signOutEpoch = invalidateOutstandingCloudConnectAttempts()
  const active = ensureActiveMurcottProfile(userDataPath)
  const configState = getMurcottCloudAuthConfig()
  const session = readCloudSession(active.profile.id, userDataPath)
  // Fence before network I/O so in-flight refreshes cannot save after sign-out.
  invalidateCloudSessionChanges(active.profile.id, userDataPath)
  if (!isMurcottCloudDevAuthEnabled() && configState.configured && session.status === 'found') {
    await leaveAccount(userDataPath, configState.config, active.profile.cloud, session.session)
    await revokeMurcottCloudSession(configState.config, session.session).catch(() => undefined)
  }
  if (connectAttempts.cloudConnectLinkEpoch() > signOutEpoch) {
    const current = ensureActiveMurcottProfile(userDataPath)
    return {
      status: 'signed-out',
      auth: getCurrentMurcottProfileAuthStatus(userDataPath),
      activeProfileId: current.index.activeProfileId,
      profiles: current.index.profiles
    }
  }
  signOutCloudSession(active.profile.id, userDataPath)
  const list = unlinkMurcottProfileFromCloud(active.profile.id, userDataPath)
  try {
    clearRelayRegionPreferenceCache(userDataPath)
  } catch {
    // A leftover latency cache must not fail the sign-out itself.
  }
  return {
    status: 'signed-out',
    auth: getCurrentMurcottProfileAuthStatus(userDataPath),
    activeProfileId: list.activeProfileId,
    profiles: list.profiles
  }
}

export async function createCloudLinkedMurcottProfile(
  userDataPath: string,
  args: CreateCloudLinkedMurcottProfileArgs,
  initialize?: (profileId: string) => void | Promise<void>
): Promise<CreateCloudLinkedMurcottProfileResult> {
  const active = ensureActiveMurcottProfile(userDataPath)
  const currentAuth = () => getCurrentMurcottProfileAuthStatus(userDataPath)
  try {
    if (isMurcottCloudDevAuthEnabled()) {
      const result = await createDevCloudLinkedMurcottProfile(
        active,
        userDataPath,
        args,
        initialize
      )
      if (result.status !== 'created') {
        return {
          status: 'reconnect-required',
          auth: getMurcottProfileAuthStatusFromProfile(active, userDataPath)
        }
      }
      return {
        status: 'created',
        auth: currentAuth(),
        ...result.list
      }
    }

    const configState = getMurcottCloudAuthConfig()
    if (!configState.configured) {
      return {
        status: 'unconfigured',
        auth: getMurcottProfileAuthStatusFromProfile(active, userDataPath)
      }
    }

    const operation = await runWithFreshMurcottCloudSession(
      configState.config,
      active,
      userDataPath,
      (session) => createMurcottCloudProfile(configState.config, session, args)
    )
    if (operation.status !== 'ok') {
      return { status: 'reconnect-required', auth: currentAuth() }
    }
    const created = operation.value
    const list = await createCloudLinkedMurcottProfileRecord(
      created.cloud,
      { name: args.name, capabilities: created.capabilities },
      userDataPath,
      (profileId) => signInCloudSession(profileId, userDataPath, created),
      initialize
    )
    return {
      status: 'created',
      auth: currentAuth(),
      ...list
    }
  } catch (error) {
    return {
      status: 'failed',
      auth: currentAuth(),
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function selectCurrentMurcottProfileOrg(
  userDataPath: string,
  orgId: string
): Promise<SelectMurcottProfileOrgResult> {
  const active = ensureActiveMurcottProfile(userDataPath)
  const currentAuth = () => getCurrentMurcottProfileAuthStatus(userDataPath)
  if (isMurcottCloudDevAuthEnabled()) {
    const result = selectDevMurcottCloudOrg(active, userDataPath, orgId)
    if (result.status !== 'updated') {
      return {
        status: 'reconnect-required',
        auth: getMurcottProfileAuthStatusFromProfile(active, userDataPath)
      }
    }
    return {
      status: 'selected',
      auth: currentAuth(),
      activeProfileId: result.list.activeProfileId,
      profiles: result.list.profiles
    }
  }

  const configState = getMurcottCloudAuthConfig()
  if (!configState.configured) {
    return {
      status: 'unconfigured',
      auth: getMurcottProfileAuthStatusFromProfile(active, userDataPath)
    }
  }
  try {
    const list = await selectCloudOrg({
      config: configState.config,
      active,
      userDataPath,
      orgId
    })
    if (!list) {
      return { status: 'reconnect-required', auth: currentAuth() }
    }
    return {
      status: 'selected',
      auth: currentAuth(),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles
    }
  } catch (error) {
    return {
      status: 'failed',
      auth: currentAuth(),
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
