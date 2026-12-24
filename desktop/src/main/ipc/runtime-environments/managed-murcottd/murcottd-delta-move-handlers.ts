import { ipcMain } from 'electron'
/** IPC for a host an older build changed after conversion: move its newer projects, or keep the server's. */
import type { IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type {
  MurcottdDeltaMovePreview,
  MurcottdDeltaMoveResult
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { requireManagedMurcottdInfrastructure } from '../../../managed-server/lifecycle/murcottd-managed-runtime-context'
import { ensureMurcottdManagedTunnel } from '../../../managed-server/lifecycle/murcottd-managed-tunnel'
import {
  keepMurcottdServerVersion,
  runMurcottdDeltaMove
} from '../../../managed-server/migration/cutover/murcottd-migration-delta-move'
import { planMurcottdDeltaMove } from '../../../managed-server/migration/cutover/murcottd-migration-delta-plan'
import { censusHostRelayTerminalsFor } from '../../../ssh/legacy-relay/endpoints/ssh-host-relay-census-for-target'
import {
  murcottdMigrationDestinationFor,
  murcottdServerAutomationEnablerFor
} from '../../../managed-server/lifecycle/murcottd-runtime-conversion-wiring'
import { enableMovedMurcottdAutomationsForTarget } from '../../../persistence/migrating-murcottd-catalog/retained-source/murcottd-migration-moved-automations'
import { requiredString } from './murcottd-runtime-lifecycle-handlers'
import { publishResolvedChangedHostStatus } from './runtime-environment-managed-tunnel'
import { runTargetLifecycle } from '../../ssh/ssh-target-lifecycle-queue'

export function registerMurcottdDeltaMoveHandlers(
  getUserDataPath: () => string,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle(
    'runtimeEnvironments:previewMurcottdDeltaMove',
    (_event, args: { sshTargetId: string }): MurcottdDeltaMovePreview => {
      const { store, target } = requireChangedHost(args)
      const plan = planMurcottdDeltaMove(getUserDataPath(), store, target)
      const { sshTargetId, environmentId, added, notReflected, blockers } = plan
      return { sshTargetId, environmentId, added, notReflected, blockers }
    }
  )
  ipc.handle(
    'runtimeEnvironments:moveMurcottdDelta',
    async (_event, args: { sshTargetId: string }): Promise<MurcottdDeltaMoveResult> => {
      const userDataPath = getUserDataPath()
      const { store, claims, target } = requireChangedHost(args)
      const environment = (await listEnvironments(userDataPath)).find(
        (entry) => entry.id === target.murcottdFence?.environmentId
      )
      if (!environment) {
        throw new Error('This host’s Murcott server is no longer registered.')
      }
      const result = await runMurcottdDeltaMove({
        userDataPath,
        store,
        claims,
        target,
        environment,
        connectDestination: async () =>
          murcottdMigrationDestinationFor(
            await ensureMurcottdManagedTunnel(userDataPath, environment.id)
          ),
        censusHost: censusHostRelayTerminalsFor(target),
        runTargetLifecycle
      })
      if (result.outcome === 'moved') {
        // Tunnel repair may have re-paired the server; read its current credentials.
        const paired = (await listEnvironments(userDataPath)).find(
          (entry) => entry.id === environment.id
        )
        const automationsLeftDisabled = await enableMovedMurcottdAutomationsForTarget(
          userDataPath,
          target.id,
          murcottdServerAutomationEnablerFor(paired ?? environment)
        ).catch((error: unknown) => {
          console.warn('[ssh] Could not re-enable moved automations:', error)
          return 0
        })
        publishResolvedChangedHostStatus(target, environment.id, automationsLeftDisabled)
      }
      return result
    }
  )
  ipc.handle(
    'runtimeEnvironments:keepMurcottdServerVersion',
    async (_event, args: { sshTargetId: string }): Promise<void> => {
      const { store, claims, target, environmentId } = requireChangedHost(args)
      await runTargetLifecycle(target.id, () =>
        keepMurcottdServerVersion({ userDataPath: getUserDataPath(), store, claims, target })
      )
      publishResolvedChangedHostStatus(target, environmentId)
    }
  )
}

function requireChangedHost(args: { sshTargetId: string } | undefined) {
  const sshTargetId = requiredString(args?.sshTargetId, 'SSH target')
  const { targetStore, claims } = requireManagedMurcottdInfrastructure()
  const store = targetStore.getMurcottdMigrationSource()
  const target = store.getSshTarget(sshTargetId)
  if (!target?.murcottdFence?.sourceChangedAt) {
    throw new Error('This SSH host has no changes from an older Murcott to resolve.')
  }
  return { store, claims, target, environmentId: target.murcottdFence.environmentId }
}
