import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { MurcottdManagedRuntimeStatus } from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { createManagedMurcottdEnvironment } from '../../../managed-server/lifecycle/murcottd-runtime-deployment'
import { getManagedMurcottdRuntimeStatus } from '../../../managed-server/lifecycle/murcottd-runtime-status'

export function registerMurcottdRuntimeLifecycleHandlers(
  options: {
    getUserDataPath: () => string
  },
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:deployMurcottd',
    async (_event, args: { name: string; sshTargetId: string; force?: boolean }) =>
      createManagedMurcottdEnvironment(options.getUserDataPath(), {
        name: requiredString(args?.name, 'Server name'),
        sshTargetId: requiredString(args?.sshTargetId, 'SSH target'),
        force: args?.force === true
      })
  )
  ipc.handle(
    'runtimeEnvironments:getMurcottdStatus',
    (
      _event,
      args: { selector: string; terminalCensus?: false }
    ): Promise<MurcottdManagedRuntimeStatus> =>
      getManagedMurcottdRuntimeStatus(
        options.getUserDataPath(),
        requiredString(args?.selector, 'Server'),
        undefined,
        args?.terminalCensus === false ? { terminalCensus: false } : {}
      )
  )
}

export function requiredString(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} is required.`)
  }
  return value.trim()
}
