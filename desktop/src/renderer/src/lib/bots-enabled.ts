// Whether bots are on: the user's setting, unless their Murcott Cloud team blocks them. Kept apart from the bot
// catalog so workspace activation and the app rail can read it without importing the catalog (which imports them).
import type { AppState } from '@/store/types'
import {
  isMurcottCloudTeamFeatureBlocked,
  MURCOTT_CLOUD_TEAM_POLICY_FLAGS
} from '../../../shared/murcott-profiles/murcott-cloud-team-policy'

export function selectBotsEnabled(
  state: Pick<AppState, 'settings' | 'murcottProfileAuthStatus'>
): boolean {
  return (
    state.settings?.botsEnabled !== false &&
    !isMurcottCloudTeamFeatureBlocked(
      state.murcottProfileAuthStatus,
      MURCOTT_CLOUD_TEAM_POLICY_FLAGS.bots
    )
  )
}
