import { redactRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { MurcottdManagedRecoveryResult } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { recoverInterruptedMurcottdActivation } from '../activation/murcottd-activation-recovery'
import {
  managedMurcottdSlot,
  resolveLinkedMurcottdContext
} from './murcottd-managed-runtime-context'

import { refreshMaintainedMurcottdPairing } from './murcottd-maintenance-pairing-refresh'
import type { LifecycleArgs } from './murcottd-managed-lifecycle'
import {
  withManagedMurcottdLifecycle,
  followLaunchedServerPort
} from './murcottd-managed-lifecycle'

export async function recoverManagedMurcottdEnvironment(
  userDataPath: string,
  args: LifecycleArgs & { acceptChangedState?: boolean }
): Promise<MurcottdManagedRecoveryResult> {
  return await withManagedMurcottdLifecycle(
    userDataPath,
    args.selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedMurcottdContext(environment, deployment, args.signal)
      const result = await recoverInterruptedMurcottdActivation({
        ...managedMurcottdSlot(context, deployment.remotePort, args.signal),
        acceptChangedState: args.acceptChangedState === true
      })
      if (result.outcome !== 'recovered') {
        return result
      }
      const updated = result.readiness
        ? await refreshMaintainedMurcottdPairing(userDataPath, environment.id, result.readiness)
        : environment
      if (result.activeVersion) {
        await followLaunchedServerPort(userDataPath, environment.id)
      }
      return {
        outcome: 'recovered',
        resolution: result.resolution,
        activeVersion: result.activeVersion,
        environment: redactRuntimeEnvironment(updated)
      }
    }
  )
}
