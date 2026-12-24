import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type {
  MurcottCloudSignInProgress,
  MurcottProfileAuthStatus,
  MurcottProfileListResult
} from '../../../shared/murcott-profiles/murcott-profiles'
import { getMurcottProfileListState } from '../../murcott-profiles/profile-index-store'
import { isMultiProfileUiEnabled } from '../../murcott-profiles/profile-ui-scope'
import type { MurcottAccountService } from '../../murcott-profiles/murcott-account-service'
import { onMurcottCloudSessionInvalidated } from '../../murcott-profiles/cloud-session/profile-cloud-session-invalidation'
import {
  broadcastMurcottProfileAuthStatusChanged,
  broadcastMurcottProfileSignInProgressChanged,
  broadcastTeamPolicyChanges
} from './murcott-profile-auth-status-broadcast'
import {
  getMurcottCloudSignInProgress,
  onMurcottCloudSignInProgressChanged
} from '../../murcott-profiles/cloud-auth/profile-cloud-sign-in-progress'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { RegisterMurcottProfileHandlersOptions } from './murcott-profile-action-handlers'

const MURCOTT_PROFILE_ACTION_IPC_CHANNELS = [
  'murcottProfiles:createLocal',
  'murcottProfiles:switch',
  'murcottProfiles:transferProject',
  'murcottProfiles:findProjectProfiles',
  'murcottProfiles:connectCurrent',
  'murcottProfiles:cancelSignIn',
  'murcottProfiles:createCloudLinked',
  'murcottProfiles:refreshAuth',
  'murcottProfiles:signOutCurrent',
  'murcottProfiles:selectOrg',
  'murcottProfiles:openCloudConsole'
] as const

const MURCOTT_PROFILE_ACCOUNT_DELETION_IPC_CHANNELS = [
  'murcottProfiles:accountDeletionPreview',
  'murcottProfiles:accountDeletionStart'
] as const

export function registerMurcottProfileHandlers(
  store: Store,
  murcottAccount: MurcottAccountService,
  options: RegisterMurcottProfileHandlersOptions = {}
): void {
  ipcMain.handle('murcottProfiles:list', (): MurcottProfileListResult => ({
    ...getMurcottProfileListState(),
    multiProfileUi: isMultiProfileUiEnabled()
  }))

  ipcMain.handle('murcottProfiles:authStatus', (): MurcottProfileAuthStatus =>
    murcottAccount.getAuthStatus()
  )

  ipcMain.handle('murcottProfiles:signInProgress', (): MurcottCloudSignInProgress | null =>
    getMurcottCloudSignInProgress()
  )

  // Push background invalidation; re-entering onAuthMutation would loop into the relay coordinator that just failed.
  onMurcottCloudSessionInvalidated(broadcastMurcottProfileAuthStatusChanged)
  broadcastTeamPolicyChanges()
  onMurcottCloudSignInProgressChanged(broadcastMurcottProfileSignInProgressChanged)

  registerLazyIpcHandleGroup(MURCOTT_PROFILE_ACTION_IPC_CHANNELS, async (ipc) => {
    const { registerMurcottProfileActionHandlers } =
      await import('./murcott-profile-action-handlers')
    registerMurcottProfileActionHandlers(store, murcottAccount, options, ipc)
  })

  registerLazyIpcHandleGroup(MURCOTT_PROFILE_ACCOUNT_DELETION_IPC_CHANNELS, async (ipc) => {
    const { registerMurcottProfileAccountDeletionHandlers } =
      await import('./murcott-profile-account-deletion-handlers')
    registerMurcottProfileAccountDeletionHandlers(murcottAccount, ipc)
  })
}
