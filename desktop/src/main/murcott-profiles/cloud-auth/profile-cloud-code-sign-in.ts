import type { ConnectCurrentMurcottProfileResult } from '../../../shared/murcott-profiles/murcott-profiles'
import type { MurcottCloudAuthConfig } from './profile-cloud-auth-config'
import { exchangeMurcottCloudAuthCode } from './profile-cloud-client'
import { cloudSignInFailure } from './profile-cloud-request-error'
import { beginCloudConnectAttempt } from './profile-cloud-connect-attempts'
import type { MurcottCloudAuthorizationCode } from './profile-cloud-pkce'
import { getCurrentMurcottProfileAuthStatus } from './profile-cloud-service'
import {
  commitExchangedCloudSession,
  type CloudSessionCommitGuards
} from '../cloud-session/profile-cloud-session-commit'
import { ensureActiveMurcottProfile } from '../profile-index-store'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'

/** Redeems a code whose browser leg ran on another device; the verifier never left this host. */
export async function signInCurrentMurcottProfileWithCode(
  userDataPath: string,
  config: MurcottCloudAuthConfig,
  code: MurcottCloudAuthorizationCode,
  guards: CloudSessionCommitGuards = {}
): Promise<ConnectCurrentMurcottProfileResult> {
  const active = ensureActiveMurcottProfile(userDataPath)
  const attempt = beginCloudConnectAttempt()
  const auth = () => getCurrentMurcottProfileAuthStatus(userDataPath)
  let exchange: Awaited<ReturnType<typeof exchangeMurcottCloudAuthCode>>
  try {
    exchange = await exchangeMurcottCloudAuthCode(config, {
      ...code,
      localProfileId: active.profile.id,
      // Created if missing: a first sign-in may come before anything else wrote it.
      machineId: await loadOrCreateHostInstallationId(userDataPath).catch(() => null)
    })
  } catch (error) {
    return {
      status: 'failed',
      auth: auth(),
      ...cloudSignInFailure(error)
    }
  }
  const outcome = await commitExchangedCloudSession({
    config,
    profileId: active.profile.id,
    userDataPath,
    attempt,
    exchange,
    guards
  })
  if (outcome.status === 'cancelled') {
    return { status: 'cancelled', auth: auth() }
  }
  if (outcome.status === 'refused') {
    // The refusal's English, and its code when it has one.
    return { ...outcome, status: 'failed', auth: auth() }
  }
  return {
    status: 'connected',
    auth: auth(),
    activeProfileId: outcome.list.activeProfileId,
    profiles: outcome.list.profiles
  }
}
