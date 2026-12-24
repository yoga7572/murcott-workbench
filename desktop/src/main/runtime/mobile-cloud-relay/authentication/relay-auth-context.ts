import type { MurcottCloudAuthConfig } from '../../../murcott-profiles/cloud-auth/profile-cloud-auth-config'
import { ensureActiveMurcottProfile } from '../../../murcott-profiles/profile-index-store'
import { readFreshMurcottCloudSession } from '../../../murcott-profiles/cloud-session/profile-cloud-session-refresh'
import type { RelayAuthContext } from './relay-auth-identity'

export async function readRelayAuthContext(
  authConfig: MurcottCloudAuthConfig,
  userDataPath: string
): Promise<RelayAuthContext | null> {
  const active = ensureActiveMurcottProfile(userDataPath)
  if (!active.profile.cloud) {
    return null
  }
  const session = await readFreshMurcottCloudSession(authConfig, active, userDataPath)
  if (session.status !== 'found') {
    return null
  }
  // Refresh/org selection can change linkage; derive identity from post-refresh profile state.
  const refreshed = ensureActiveMurcottProfile(userDataPath)
  const cloud = refreshed.profile.cloud
  if (!cloud || refreshed.profile.id !== active.profile.id) {
    return null
  }
  return {
    identity: {
      userId: cloud.userId,
      profileId: cloud.cloudProfileId,
      organizationId: cloud.activeOrgId ?? ''
    },
    accessToken: session.session.accessToken,
    relayEntitled: session.session.capabilities.flags['relay.use'] === true
  }
}
