// Whether phones signed in to this Murcott account may open its computers: Murcott Cloud's per-account
// switch, read from the signed-in session. Off, signed out or before the session loads: nothing runs.
import { MURCOTT_CLOUD_PHONE_SIGN_IN_FLAG } from '../../shared/murcott-profiles/murcott-cloud-capabilities'
import { isActiveCloudFlagOn } from '../murcott-profiles/cloud-auth/active-team-capabilities'

export function phoneSignInOn(): boolean {
  return isActiveCloudFlagOn(MURCOTT_CLOUD_PHONE_SIGN_IN_FLAG)
}
