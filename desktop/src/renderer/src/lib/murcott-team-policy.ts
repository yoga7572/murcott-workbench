import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  isMurcottCloudTeamFeatureBlocked,
  type MurcottCloudTeamFeatureFlag
} from '../../../shared/murcott-profiles/murcott-cloud-team-policy'

export function useMurcottTeamFeatureBlocked(flag: MurcottCloudTeamFeatureFlag): boolean {
  return useAppStoreKey('murcottProfileAuthStatus', (murcottProfileAuthStatus) =>
    isMurcottCloudTeamFeatureBlocked(murcottProfileAuthStatus, flag)
  )
}
