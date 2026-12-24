import { MURCOTT_CLOUD_TEAM_POLICY_FLAGS } from '../../shared/murcott-profiles/murcott-cloud-team-policy'
import { isTeamFeatureBlocked } from '../murcott-profiles/cloud-auth/active-team-capabilities'

export function isKeepAwakeBlockedByTeam(): boolean {
  return isTeamFeatureBlocked(MURCOTT_CLOUD_TEAM_POLICY_FLAGS.keepAwake)
}
