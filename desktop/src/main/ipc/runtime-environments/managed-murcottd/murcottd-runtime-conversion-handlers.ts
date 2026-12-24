import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  MurcottdManagedConversionResult,
  MurcottdManagedPendingMigrationRow
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { listPendingManagedMurcottdMigrations } from '../../../managed-server/lifecycle/murcottd-managed-migration-status'
import { convertSshTargetToManagedMurcottd } from '../../../managed-server/lifecycle/murcottd-runtime-conversion'
import { conversionCollaborators } from '../../../managed-server/lifecycle/murcottd-runtime-conversion-wiring'
import { requiredString } from './murcottd-runtime-lifecycle-handlers'

export function registerMurcottdRuntimeConversionHandlers(
  getUserDataPath: () => string,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:convertSshHostToManagedMurcottd',
    (
      _event,
      args: { sshTargetId: string; name: string }
    ): Promise<MurcottdManagedConversionResult> => {
      return convertSshTargetToManagedMurcottd(getUserDataPath(), {
        sshTargetId: requiredString(args?.sshTargetId, 'SSH target'),
        name: requiredString(args?.name, 'Server name'),
        ...conversionCollaborators()
      })
    }
  )
  ipc.handle(
    'runtimeEnvironments:listPendingMurcottdMigrations',
    (): MurcottdManagedPendingMigrationRow[] =>
      listPendingManagedMurcottdMigrations(getUserDataPath())
  )
}
