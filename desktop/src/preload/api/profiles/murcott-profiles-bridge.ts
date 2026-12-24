import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { PreloadApi } from '../../api-types'
import {
  MURCOTT_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  MURCOTT_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
} from '../../../shared/murcott-profiles/murcott-profile-channels'
import type {
  MurcottCloudSignInProgress,
  MurcottProfileListResult,
  SwitchMurcottProfileResult,
  TransferMurcottProfileProjectResult
} from '../../../shared/murcott-profiles/murcott-profiles'
import { prepareAndInvokeAppRestart } from '../../renderer/restart/renderer-restart-wiring'
import { awaitBeforeUnloadCheckpoint } from '../../renderer/renderer-runtime'

export const murcottProfilesApi = {
  initialManagedDevice: process.argv.includes('--murcott-managed-device'),
  list: () => ipcRenderer.invoke('murcottProfiles:list'),
  authStatus: () => ipcRenderer.invoke('murcottProfiles:authStatus'),
  onAuthStatusChanged: (callback: () => void): (() => void) => {
    const listener = (): void => callback()
    return subscribeToIpc(MURCOTT_PROFILE_AUTH_STATUS_CHANGED_CHANNEL, listener)
  },
  onSignInProgressChanged: (
    callback: (progress: MurcottCloudSignInProgress | null) => void
  ): (() => void) => {
    const listener = (_event: unknown, progress: MurcottCloudSignInProgress | null): void =>
      callback(progress)
    return subscribeToIpc(MURCOTT_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL, listener)
  },
  createLocal: (args) => ipcRenderer.invoke('murcottProfiles:createLocal', args),
  createCloudLinked: (args) => ipcRenderer.invoke('murcottProfiles:createCloudLinked', args),
  switchProfile: (args) =>
    prepareAndInvokeAppRestart(
      window,
      (): Promise<SwitchMurcottProfileResult> => ipcRenderer.invoke('murcottProfiles:switch', args),
      awaitBeforeUnloadCheckpoint,
      (result) => result.status !== 'already-active'
    ),
  transferProject: async (args) => {
    const invoke = (): Promise<TransferMurcottProfileProjectResult> =>
      ipcRenderer.invoke('murcottProfiles:transferProject', args)
    if (args.mode !== 'move') {
      return invoke()
    }
    const current: MurcottProfileListResult = await ipcRenderer.invoke('murcottProfiles:list')
    if (args.sourceProfileId !== current.activeProfileId) {
      return invoke()
    }
    return prepareAndInvokeAppRestart(
      window,
      invoke,
      awaitBeforeUnloadCheckpoint,
      (result) => result.status === 'transferred' && result.appExit !== undefined
    )
  },
  findProjectProfiles: (args) => ipcRenderer.invoke('murcottProfiles:findProjectProfiles', args),
  connectCurrent: () => ipcRenderer.invoke('murcottProfiles:connectCurrent'),
  signInProgress: () => ipcRenderer.invoke('murcottProfiles:signInProgress'),
  cancelSignIn: () => ipcRenderer.invoke('murcottProfiles:cancelSignIn'),
  refreshAuth: () => ipcRenderer.invoke('murcottProfiles:refreshAuth'),
  signOutCurrent: () => ipcRenderer.invoke('murcottProfiles:signOutCurrent'),
  selectOrg: (args) => ipcRenderer.invoke('murcottProfiles:selectOrg', args),
  openCloudConsole: (args) => ipcRenderer.invoke('murcottProfiles:openCloudConsole', args),
  accountDeletionPreview: () => ipcRenderer.invoke('murcottProfiles:accountDeletionPreview'),
  accountDeletionStart: (args) => ipcRenderer.invoke('murcottProfiles:accountDeletionStart', args)
} satisfies PreloadApi['murcottProfiles']
