/** Managed murcottd servers over SSH; desktop-only, so web clients leave it undefined. */
import { ipcRenderer } from 'electron'
import type {
  MurcottdDeltaMovePreview,
  MurcottdDeltaMoveResult,
  MurcottdManagedCancelStopResult,
  MurcottdManagedConversionResult,
  MurcottdManagedDeployResult,
  MurcottdManagedForgetResult,
  MurcottdManagedPastLiveTerminals,
  MurcottdManagedPendingMigrationRow,
  MurcottdManagedRecoveryResult,
  MurcottdManagedRestartResult,
  MurcottdManagedStaleLockReclaimRequest,
  MurcottdManagedStaleLockReclaimResult,
  MurcottdManagedRollbackResult,
  MurcottdManagedRuntimeStatus,
  MurcottdManagedStopResult
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import type { PublicKnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  RuntimeSshAccessLinkRequest,
  RuntimeSshAccessUnlinkRequest
} from '../../../shared/remote-runtime/host-catalog/runtime-ssh-access'

export type ManagedMurcottdPreloadApi = {
  deploy: (args: {
    name: string
    sshTargetId: string
    force?: boolean
  }) => Promise<MurcottdManagedDeployResult>
  /** `terminalCensus: false` skips asking the host for its terminal count. */
  getStatus: (args: {
    selector: string
    terminalCensus?: false
  }) => Promise<MurcottdManagedRuntimeStatus>
  update: (args: {
    selector: string
    force?: boolean
    pastLiveTerminals?: MurcottdManagedPastLiveTerminals
  }) => Promise<MurcottdManagedDeployResult>
  rollback: (args: { selector: string }) => Promise<MurcottdManagedRollbackResult>
  recover: (args: {
    selector: string
    /** Restore the snapshot over state a rejected build changed; see MURCOTTD_RECOVERY_CHANGED_STATE_CODE. */
    acceptChangedState?: boolean
  }) => Promise<MurcottdManagedRecoveryResult>
  /** Restarts from this client's SSH session; refused while terminals run. */
  restart: (args: { selector: string }) => Promise<MurcottdManagedRestartResult>
  /** Without `yes`, only reports whether the host's instance lock may be cleared. */
  reclaimStaleLock: (
    args: { selector: string } & MurcottdManagedStaleLockReclaimRequest
  ) => Promise<MurcottdManagedStaleLockReclaimResult>
  stop: (args: { selector: string }) => Promise<MurcottdManagedStopResult>
  cancelStop: (args: { selector: string }) => Promise<MurcottdManagedCancelStopResult>
  forget: (args: { selector: string }) => Promise<MurcottdManagedForgetResult>
  linkSshAccess: (args: RuntimeSshAccessLinkRequest) => Promise<PublicKnownRuntimeEnvironment>
  unlinkSshAccess: (args: RuntimeSshAccessUnlinkRequest) => Promise<PublicKnownRuntimeEnvironment>
  convertSshHost: (args: {
    sshTargetId: string
    name: string
  }) => Promise<MurcottdManagedConversionResult>
  listPendingMigrations: () => Promise<MurcottdManagedPendingMigrationRow[]>
  previewDeltaMove: (args: { sshTargetId: string }) => Promise<MurcottdDeltaMovePreview>
  moveDelta: (args: { sshTargetId: string }) => Promise<MurcottdDeltaMoveResult>
  keepServerVersion: (args: { sshTargetId: string }) => Promise<void>
  /** "Move anyway": the next connect leaves what can't move on this desktop. */
  allowMoveLeavingBehind: (args: { sshTargetId: string }) => Promise<void>
}

export const managedMurcottdApi: ManagedMurcottdPreloadApi = {
  deploy: (args) => ipcRenderer.invoke('runtimeEnvironments:deployMurcottd', args),
  getStatus: (args) => ipcRenderer.invoke('runtimeEnvironments:getMurcottdStatus', args),
  update: (args) => ipcRenderer.invoke('runtimeEnvironments:updateMurcottd', args),
  rollback: (args) => ipcRenderer.invoke('runtimeEnvironments:rollbackMurcottd', args),
  recover: (args) => ipcRenderer.invoke('runtimeEnvironments:recoverMurcottd', args),
  restart: (args) => ipcRenderer.invoke('runtimeEnvironments:restartMurcottd', args),
  reclaimStaleLock: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:reclaimMurcottdStaleLock', args),
  stop: (args) => ipcRenderer.invoke('runtimeEnvironments:stopMurcottd', args),
  cancelStop: (args) => ipcRenderer.invoke('runtimeEnvironments:cancelMurcottdStop', args),
  forget: (args) => ipcRenderer.invoke('runtimeEnvironments:forgetMurcottd', args),
  linkSshAccess: (args) => ipcRenderer.invoke('runtimeEnvironments:linkSshAccess', args),
  unlinkSshAccess: (args) => ipcRenderer.invoke('runtimeEnvironments:unlinkSshAccess', args),
  convertSshHost: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:convertSshHostToManagedMurcottd', args),
  listPendingMigrations: () =>
    ipcRenderer.invoke('runtimeEnvironments:listPendingMurcottdMigrations'),
  previewDeltaMove: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:previewMurcottdDeltaMove', args),
  moveDelta: (args) => ipcRenderer.invoke('runtimeEnvironments:moveMurcottdDelta', args),
  keepServerVersion: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:keepMurcottdServerVersion', args),
  allowMoveLeavingBehind: (args) =>
    ipcRenderer.invoke('runtimeEnvironments:allowMurcottdMoveLeavingBehind', args)
}
