import type { PreloadApi } from '../../../../../preload/api-types'
import {
  DEFAULT_LOCAL_MURCOTT_PROFILE_ID,
  createDefaultLocalMurcottProfile
} from '../../../../../shared/murcott-profiles/murcott-profiles'
import { noopUnsubscribe } from '../web-storage'

export function createWebMurcottProfilesApi(): Partial<PreloadApi> {
  const webMurcottProfileAuthStatus = () =>
    Promise.resolve({
      activeProfileId: DEFAULT_LOCAL_MURCOTT_PROFILE_ID,
      configured: false,
      state: 'unconfigured' as const,
      persistence: 'none' as const,
      setupMessage: 'Murcott Cloud sign-in is not available in the browser fallback.'
    })
  return {
    murcottProfiles: {
      list: () =>
        Promise.resolve({
          activeProfileId: DEFAULT_LOCAL_MURCOTT_PROFILE_ID,
          profiles: [createDefaultLocalMurcottProfile(0)],
          multiProfileUi: false
        }),
      authStatus: webMurcottProfileAuthStatus,
      onAuthStatusChanged: () => noopUnsubscribe,
      onSignInProgressChanged: () => noopUnsubscribe,
      createLocal: () =>
        Promise.resolve({
          activeProfileId: DEFAULT_LOCAL_MURCOTT_PROFILE_ID,
          profiles: [createDefaultLocalMurcottProfile(0)],
          profile: createDefaultLocalMurcottProfile(0)
        }),
      createCloudLinked: async () => ({
        status: 'unconfigured',
        auth: await webMurcottProfileAuthStatus()
      }),
      switchProfile: () => Promise.resolve({ status: 'already-active' }),
      transferProject: (args) =>
        Promise.resolve({
          status: 'duplicate-target',
          sourceProfileId: args.sourceProfileId,
          targetProfileId: args.targetProfileId,
          sourceRepoId: args.repoId,
          duplicateRepoId: args.repoId
        }),
      findProjectProfiles: async () => ({ projects: [] }),
      connectCurrent: async () => ({
        status: 'unconfigured',
        auth: await webMurcottProfileAuthStatus()
      }),
      signInProgress: async () => null,
      cancelSignIn: async () => {},
      refreshAuth: async () => ({
        status: 'unconfigured',
        auth: await webMurcottProfileAuthStatus()
      }),
      signOutCurrent: async () => ({
        status: 'signed-out',
        auth: await webMurcottProfileAuthStatus(),
        activeProfileId: DEFAULT_LOCAL_MURCOTT_PROFILE_ID,
        profiles: [createDefaultLocalMurcottProfile(0)]
      }),
      selectOrg: async () => ({
        status: 'unconfigured',
        auth: await webMurcottProfileAuthStatus()
      }),
      openCloudConsole: async () => ({ status: 'unconfigured' }),
      accountDeletionPreview: async () => ({ status: 'unconfigured' }),
      accountDeletionStart: async () => ({
        status: 'failed',
        error: '',
        errorCode: 'unconfigured'
      })
    }
  }
}
