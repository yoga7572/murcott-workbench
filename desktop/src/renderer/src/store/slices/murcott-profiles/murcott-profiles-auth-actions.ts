import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { hostCopyCodeText } from '@/lib/host-copy/host-copy-text'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  ConnectCurrentMurcottProfileResult,
  CreateCloudLinkedMurcottProfileResult,
  RefreshCurrentMurcottProfileAuthResult,
  SelectMurcottProfileOrgResult,
  SignOutCurrentMurcottProfileResult
} from '../../../../../shared/murcott-profiles/murcott-profiles'
import type { AppState } from '../../types'
import { SIGN_IN_FAILED_TOAST_ID } from './murcott-sign-in-failed-toast-id'

function showSignInFailedToast(description: string): void {
  toast.error(
    translate('auto.store.slices.murcott.profiles.33290e88ed', 'Failed to connect profile'),
    {
      id: SIGN_IN_FAILED_TOAST_ID,
      // Why: it lands while the person is still in the browser, so it waits for them.
      duration: Infinity,
      description
    }
  )
}

export type MurcottProfilesAuthActions = {
  createCloudLinkedMurcottProfile: (args: {
    orgId?: string
    name?: string
  }) => Promise<CreateCloudLinkedMurcottProfileResult | null>
  connectCurrentMurcottProfile: () => Promise<ConnectCurrentMurcottProfileResult | null>
  refreshCurrentMurcottProfileAuth: () => Promise<RefreshCurrentMurcottProfileAuthResult | null>
  signOutCurrentMurcottProfile: (options?: {
    suppressSuccessToast?: boolean
  }) => Promise<SignOutCurrentMurcottProfileResult | null>
  selectMurcottProfileOrg: (orgId: string) => Promise<SelectMurcottProfileOrgResult | null>
}

export const createMurcottProfilesAuthActions: StateCreator<
  AppState,
  [],
  [],
  MurcottProfilesAuthActions
> = (set, get) => {
  let nextConnectAttempt = 0
  let appliedConnectAttempt = 0

  return {
    createCloudLinkedMurcottProfile: async (args) => {
      try {
        const result = await window.api.murcottProfiles.createCloudLinked(args)
        set({
          murcottProfileAuthStatus: result.auth,
          ...(result.status === 'created'
            ? {
                activeMurcottProfileId: result.activeProfileId,
                murcottProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'created') {
          toast.success(
            translate('auto.store.slices.murcott.profiles.319d7cf39b', 'Cloud profile created')
          )
        } else if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.murcott.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.murcott.profiles.f0c9e11a6d',
              'Failed to create cloud profile'
            ),
            { description: result.error }
          )
          // A profile whose local setup failed is still saved, so list it.
          void get().fetchMurcottProfiles()
        }
        return result
      } catch (err) {
        console.error('Failed to create Murcott cloud profile:', err)
        toast.error(
          translate(
            'auto.store.slices.murcott.profiles.f0c9e11a6d',
            'Failed to create cloud profile'
          ),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    },

    connectCurrentMurcottProfile: async () => {
      const attempt = ++nextConnectAttempt
      try {
        // Pending PKCE must not block retry; newer linked waits supersede older callbacks.
        const result = await window.api.murcottProfiles.connectCurrent()
        if (attempt < appliedConnectAttempt) {
          return result
        }
        // Why: a new failure updates the toast in place; dismissing first can swallow it mid-exit.
        // A superseded attempt's late result must not clear a newer attempt's failure.
        if (attempt === nextConnectAttempt && result.status !== 'failed') {
          toast.dismiss(SIGN_IN_FAILED_TOAST_ID)
        }
        const alreadyConnected = get().murcottProfileAuthStatus?.state === 'connected'
        set({
          murcottProfileAuthStatus: result.auth,
          ...(result.status === 'connected'
            ? {
                activeMurcottProfileId: result.activeProfileId,
                murcottProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'connected') {
          appliedConnectAttempt = attempt
          if (!alreadyConnected) {
            toast.success(
              translate('auto.store.slices.murcott.profiles.9fcb07a796', 'Profile connected')
            )
          }
        } else if (result.status === 'unconfigured') {
          toast.error(
            translate(
              'auto.store.slices.murcott.profiles.8b8fa73174',
              'Murcott Cloud sign-in is not configured'
            ),
            {
              description: result.auth.setupMessage
            }
          )
        } else if (result.status === 'timed-out' && !alreadyConnected) {
          toast.error(
            translate('auto.store.slices.murcott.profiles.signInTimedOut', 'Sign-in timed out')
          )
        } else if (
          result.status === 'failed' &&
          !alreadyConnected &&
          result.auth.state !== 'connected'
        ) {
          showSignInFailedToast(
            hostCopyCodeText(result.errorCode, translate, result.errorParams) ?? result.error
          )
        }
        return result
      } catch (err) {
        console.error('Failed to connect Murcott profile:', err)
        if (
          attempt >= appliedConnectAttempt &&
          get().murcottProfileAuthStatus?.state !== 'connected'
        ) {
          showSignInFailedToast(readIpcErrorDetail(err) ?? String(err))
        }
        return null
      }
    },

    refreshCurrentMurcottProfileAuth: async () => {
      try {
        const result = await window.api.murcottProfiles.refreshAuth()
        set({
          murcottProfileAuthStatus: result.auth,
          ...(result.status === 'refreshed'
            ? {
                activeMurcottProfileId: result.activeProfileId,
                murcottProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.murcott.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.murcott.profiles.2f6c78a039',
              'Failed to refresh profile auth'
            ),
            { description: result.error }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to refresh Murcott profile auth:', err)
        toast.error(
          translate(
            'auto.store.slices.murcott.profiles.2f6c78a039',
            'Failed to refresh profile auth'
          ),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    },

    signOutCurrentMurcottProfile: async (options) => {
      nextConnectAttempt += 1
      appliedConnectAttempt = nextConnectAttempt
      toast.dismiss(SIGN_IN_FAILED_TOAST_ID)
      try {
        const result = await window.api.murcottProfiles.signOutCurrent()
        set({
          activeMurcottProfileId: result.activeProfileId,
          murcottProfiles: result.profiles,
          murcottProfileAuthStatus: result.auth
        })
        if (!options?.suppressSuccessToast && result.auth.state !== 'connected') {
          toast.success(
            translate('auto.store.slices.murcott.profiles.a37b5e6d37', 'Signed out of Murcott')
          )
        }
        return result
      } catch (err) {
        console.error('Failed to sign out of Murcott profile:', err)
        toast.error(
          translate('auto.store.slices.murcott.profiles.83600521e7', 'Failed to sign out'),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    },

    selectMurcottProfileOrg: async (orgId) => {
      try {
        const result = await window.api.murcottProfiles.selectOrg({ orgId })
        set({
          murcottProfileAuthStatus: result.auth,
          ...(result.status === 'selected'
            ? {
                activeMurcottProfileId: result.activeProfileId,
                murcottProfiles: result.profiles
              }
            : {})
        })
        if (result.status === 'reconnect-required') {
          toast.error(
            translate('auto.store.slices.murcott.profiles.d6e764e7db', 'Reconnect this profile')
          )
        } else if (result.status === 'failed') {
          toast.error(
            translate(
              'auto.store.slices.murcott.profiles.76deec8f58',
              'Failed to switch organization'
            ),
            { description: result.error }
          )
        }
        return result
      } catch (err) {
        console.error('Failed to switch Murcott profile org:', err)
        toast.error(
          translate(
            'auto.store.slices.murcott.profiles.76deec8f58',
            'Failed to switch organization'
          ),
          {
            description: readIpcErrorDetail(err) ?? String(err)
          }
        )
        return null
      }
    }
  }
}
