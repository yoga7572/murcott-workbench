import { MURCOTT_CLOUD_PHONE_SIGN_IN_FLAG } from './murcott-cloud-capabilities'
import {
  isMurcottCloudTeamFeatureBlocked,
  MURCOTT_CLOUD_TEAM_POLICY_FLAGS
} from './murcott-cloud-team-policy'
import type { MurcottProfileAuthStatus } from './murcott-profiles'

/** UI only: whether phones signed in to this account can open this computer. */
export function canPhonesSignInToOpen(auth: MurcottProfileAuthStatus | null): boolean {
  return (
    auth?.state === 'connected' &&
    auth.capabilities?.flags[MURCOTT_CLOUD_PHONE_SIGN_IN_FLAG] === true &&
    !isMurcottCloudTeamFeatureBlocked(auth, MURCOTT_CLOUD_TEAM_POLICY_FLAGS.mobileRelay)
  )
}
