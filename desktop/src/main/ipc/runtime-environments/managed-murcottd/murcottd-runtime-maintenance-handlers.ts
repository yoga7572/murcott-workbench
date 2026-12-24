import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import { registerManagedServerActions } from '../../../runtime/hosts/management/managed-server-actions-registry'
import {
  createManagedMurcottdActions,
  reclaimManagedMurcottdStaleLock,
  restartManagedMurcottd,
  type ManagedMurcottdActionOptions
} from './managed-murcottd-actions'
import { requiredString } from './murcottd-runtime-lifecycle-handlers'

export function registerMurcottdRuntimeMaintenanceHandlers(
  options: ManagedMurcottdActionOptions,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const actions = createManagedMurcottdActions(options)
  // CLI runtime RPC uses these same managedServer actions.
  registerManagedServerActions(actions)
  ipc.handle(
    'runtimeEnvironments:updateMurcottd',
    async (
      _event,
      args: {
        selector: string
        force?: boolean
        pastLiveTerminals?: { incumbentVersion?: unknown; uncounted?: unknown }
      }
    ) => {
      const incumbentVersion = args?.pastLiveTerminals?.incumbentVersion
      const pastLiveTerminals =
        args?.pastLiveTerminals &&
        (typeof incumbentVersion === 'string' || incumbentVersion === null)
          ? {
              incumbentVersion,
              ...(args.pastLiveTerminals.uncounted === true ? { uncounted: true as const } : {})
            }
          : undefined
      return actions.update(
        requiredString(args?.selector, 'Server'),
        args?.force === true,
        pastLiveTerminals
      )
    }
  )
  ipc.handle('runtimeEnvironments:rollbackMurcottd', async (_event, args: { selector: string }) =>
    actions.rollback(requiredString(args?.selector, 'Server'))
  )
  ipc.handle(
    'runtimeEnvironments:recoverMurcottd',
    async (_event, args: { selector: string; acceptChangedState?: boolean }) =>
      actions.recover(requiredString(args?.selector, 'Server'), args?.acceptChangedState === true)
  )
  ipc.handle('runtimeEnvironments:restartMurcottd', async (_event, args: { selector: string }) =>
    restartManagedMurcottd(options, requiredString(args?.selector, 'Server'))
  )
  ipc.handle(
    'runtimeEnvironments:reclaimMurcottdStaleLock',
    async (_event, args: { selector: string; yes?: boolean; expectNonce?: string }) =>
      reclaimManagedMurcottdStaleLock(
        options,
        requiredString(args?.selector, 'Server'),
        // A confirmation without the checked record's nonce could clear a lock written since.
        args?.yes === true
          ? { yes: true, expectNonce: requiredString(args.expectNonce, 'The checked lock') }
          : { yes: false }
      )
  )
  ipc.handle('runtimeEnvironments:stopMurcottd', async (_event, args: { selector: string }) =>
    actions.stop(requiredString(args?.selector, 'Server'))
  )
  ipc.handle('runtimeEnvironments:cancelMurcottdStop', async (_event, args: { selector: string }) =>
    actions.cancelStop(requiredString(args?.selector, 'Server'))
  )
  ipc.handle('runtimeEnvironments:forgetMurcottd', async (_event, args: { selector: string }) =>
    actions.forget(requiredString(args?.selector, 'Server'))
  )
}
