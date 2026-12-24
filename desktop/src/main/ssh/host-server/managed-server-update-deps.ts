import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { ManagedServerUpdateDeps } from './managed-server-update-check'
import { requireManagedMurcottdTargetStore } from '../../managed-server/lifecycle/murcottd-managed-runtime-context'
import {
  murcottdUpdateFailedThisLaunch,
  recordMurcottdUpdateFailedThisLaunch
} from '../../managed-server/lifecycle/murcottd-managed-update-failure-memory'

export function managedServerUpdateDeps(userDataPath: string): ManagedServerUpdateDeps {
  const registry = requireManagedMurcottdTargetStore()
  const appVersion = getAppEnvironment().getVersion()
  return {
    // Only managed murcottd hosts update; keep the deploy/install stack out of eager main.
    autoUpdate: async (environmentId, options) => {
      const { autoUpdateManagedMurcottdEnvironment } =
        await import('../../managed-server/lifecycle/murcottd-managed-auto-update')
      return await autoUpdateManagedMurcottdEnvironment(userDataPath, {
        environmentId,
        appVersion,
        ...options
      })
    },
    // Re-read the store: caller snapshots may predate an overlapping check's failure.
    recordedUpdateFailure: (target) => {
      const failure = (registry.getTarget(target.id) ?? target).managedServerUpdateFailure
      return failure?.appVersion === appVersion ? failure.reason : null
    },
    // Only attempted failures suppress retry; keep launch-only state out of peer-published SshTarget.
    failedThisLaunch: (target) => murcottdUpdateFailedThisLaunch({ kind: 'ssh', id: target.id }),
    recordUpdateFailure: (target, reason) => {
      recordMurcottdUpdateFailedThisLaunch(
        { kind: 'ssh', id: target.id },
        { code: 'murcottd_update_failed', reason }
      )
      registry.updateTarget(target.id, { managedServerUpdateFailure: { reason, appVersion } })
    },
    clearUpdateFailure: (target) => {
      registry.updateTarget(target.id, { managedServerUpdateFailure: undefined })
    }
  }
}
