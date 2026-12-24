import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type {
  MurcottCloudSignInProgress,
  MurcottProfileAuthStatus,
  MurcottProfileSummary,
  SwitchMurcottProfileResult,
  TransferMurcottProfileProjectArgs,
  TransferMurcottProfileProjectResult
} from '../../../../../shared/murcott-profiles/murcott-profiles'
import type { AppState } from '../../types'
import { deferAsyncActions } from '../../lazy-async-slice-actions'
import type { MurcottProfilesAuthActions } from './murcott-profiles-auth-actions'

export type MurcottProfilesSlice = MurcottProfilesAuthActions & {
  murcottProfiles: MurcottProfileSummary[]
  activeMurcottProfileId: string | null
  murcottProfileAuthStatus: MurcottProfileAuthStatus | null
  murcottProfileAuthStatusError: string | null
  murcottProfileAuthStatusLoading: boolean
  murcottProfileSignInProgress: MurcottCloudSignInProgress | null
  murcottProfilesMultiProfileUi: boolean
  murcottProfilesLoading: boolean
  murcottProfileSwitching: boolean
  fetchMurcottProfiles: () => Promise<void>
  fetchMurcottProfileAuthStatus: (
    reason?: 'initial' | 'retry' | 'refresh' | 'mount'
  ) => Promise<MurcottProfileAuthStatus | null>
  createLocalMurcottProfile: (name?: string) => Promise<MurcottProfileSummary | null>
  switchMurcottProfile: (profileId: string) => Promise<SwitchMurcottProfileResult | null>
  transferMurcottProfileProject: (
    args: TransferMurcottProfileProjectArgs
  ) => Promise<TransferMurcottProfileProjectResult | null>
}

function formatAuthStatusError(err: unknown): string {
  return (
    readIpcErrorDetail(err) ??
    translate(
      'auto.store.slices.murcott.profiles.authStatusFailed',
      'Could not verify your organization sign-in status.'
    )
  )
}

// Auth actions never reject; a chunk that fails to load settles to their failure result with feedback.
function authActionLoadFailure(error: unknown): null {
  console.error('Failed to load Murcott profile auth actions:', error)
  toast.error(
    translate('auto.store.slices.murcott.profiles.33290e88ed', 'Failed to connect profile'),
    {
      description: readIpcErrorDetail(error) ?? String(error)
    }
  )
  return null
}

// Main pushes session and team-policy changes as forced reads, so a surface mount just after a good read reuses it.
const MOUNT_READ_FRESH_MS = 60_000

const createAuthStatusReader: StateCreator<
  AppState,
  [],
  [],
  MurcottProfilesSlice['fetchMurcottProfileAuthStatus']
> = (set, get) => {
  let pending: Promise<MurcottProfileAuthStatus | null> | null = null
  let readAt = Number.NEGATIVE_INFINITY

  return (reason = 'refresh') => {
    const { murcottProfileAuthStatus, murcottProfileAuthStatusError } = get()
    if (reason === 'initial' && (murcottProfileAuthStatus || murcottProfileAuthStatusError)) {
      return Promise.resolve(murcottProfileAuthStatus)
    }
    if (
      reason === 'mount' &&
      murcottProfileAuthStatus &&
      !murcottProfileAuthStatusError &&
      Date.now() - readAt < MOUNT_READ_FRESH_MS
    ) {
      return Promise.resolve(murcottProfileAuthStatus)
    }
    // Gate mounts and retries share a read. An auth-change notification needs a fresh snapshot.
    if (pending && reason !== 'refresh') {
      return pending
    }
    const request = Promise.resolve()
      .then(() => window.api.murcottProfiles.authStatus())
      .then((status) => {
        if (pending === request) {
          readAt = Date.now()
          set({ murcottProfileAuthStatus: status, murcottProfileAuthStatusError: null })
        }
        return status
      })
      .catch((err: unknown) => {
        if (pending === request) {
          console.error('Failed to fetch Murcott profile auth status:', err)
          set({ murcottProfileAuthStatusError: formatAuthStatusError(err) })
        }
        return null
      })
      .finally(() => {
        if (pending === request) {
          pending = null
          set({ murcottProfileAuthStatusLoading: false })
        }
      })
    pending = request
    set({ murcottProfileAuthStatusLoading: true })
    return request
  }
}

export const createMurcottProfilesSlice: StateCreator<AppState, [], [], MurcottProfilesSlice> = (
  set,
  get,
  api
) => ({
  murcottProfiles: [],
  activeMurcottProfileId: null,
  murcottProfileAuthStatus: null,
  murcottProfileAuthStatusError: null,
  murcottProfileAuthStatusLoading: false,
  murcottProfileSignInProgress: null,
  murcottProfilesMultiProfileUi: false,
  murcottProfilesLoading: false,
  murcottProfileSwitching: false,

  fetchMurcottProfiles: async () => {
    set({ murcottProfilesLoading: true })
    try {
      const [state] = await Promise.all([
        window.api.murcottProfiles.list(),
        get().fetchMurcottProfileAuthStatus('initial')
      ])
      set({
        activeMurcottProfileId: state.activeProfileId,
        murcottProfiles: state.profiles,
        murcottProfilesMultiProfileUi: state.multiProfileUi
      })
    } catch (err) {
      console.error('Failed to fetch Murcott profiles:', err)
    } finally {
      set({ murcottProfilesLoading: false })
    }
  },

  fetchMurcottProfileAuthStatus: createAuthStatusReader(set, get, api),

  createLocalMurcottProfile: async (name) => {
    try {
      const state = await window.api.murcottProfiles.createLocal({ name })
      set({
        activeMurcottProfileId: state.activeProfileId,
        murcottProfiles: state.profiles
      })
      void get().fetchMurcottProfileAuthStatus()
      return state.profile
    } catch (err) {
      console.error('Failed to create Murcott profile:', err)
      toast.error(
        translate('auto.store.slices.murcott.profiles.612f7f6861', 'Failed to create profile'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  },

  // Sign-in, sign-out and org actions run on user request, so their code loads on first call.
  ...deferAsyncActions(
    () =>
      import('./murcott-profiles-auth-actions').then((m) =>
        m.createMurcottProfilesAuthActions(set, get, api)
      ),
    [
      'createCloudLinkedMurcottProfile',
      'connectCurrentMurcottProfile',
      'refreshCurrentMurcottProfileAuth',
      'signOutCurrentMurcottProfile',
      'selectMurcottProfileOrg'
    ],
    {
      createCloudLinkedMurcottProfile: authActionLoadFailure,
      connectCurrentMurcottProfile: authActionLoadFailure,
      refreshCurrentMurcottProfileAuth: authActionLoadFailure,
      signOutCurrentMurcottProfile: authActionLoadFailure,
      selectMurcottProfileOrg: authActionLoadFailure
    }
  ),

  switchMurcottProfile: async (profileId) => {
    if (!profileId || profileId === get().activeMurcottProfileId) {
      return { status: 'already-active' }
    }
    set({ murcottProfileSwitching: true })
    try {
      const result = await window.api.murcottProfiles.switchProfile({ profileId })
      if (result?.status !== 'relaunching' && result?.status !== 'relaunch-failed') {
        // Only a committed switch locks the switcher; stale already-active answers must unlock it.
        set({ murcottProfileSwitching: false })
      }
      return result
    } catch (err) {
      console.error('Failed to switch Murcott profile:', err)
      set({ murcottProfileSwitching: false })
      toast.error(
        translate('auto.store.slices.murcott.profiles.7d4bc516ee', 'Failed to switch profile'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  },

  transferMurcottProfileProject: async (args) => {
    try {
      const result = await window.api.murcottProfiles.transferProject(args)
      if (result.status === 'duplicate-target') {
        toast.error(
          translate(
            'auto.store.slices.murcott.profiles.f518e89aa5',
            'Project already exists in that profile'
          )
        )
      }
      if (result.status === 'transferred' && result.appExit) {
        set({ murcottProfileSwitching: true })
      }
      return result
    } catch (err) {
      console.error('Failed to transfer Murcott profile project:', err)
      toast.error(
        translate('auto.store.slices.murcott.profiles.f03ae7f27b', 'Failed to transfer project'),
        {
          description: readIpcErrorDetail(err) ?? String(err)
        }
      )
      return null
    }
  }
})
