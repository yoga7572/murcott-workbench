import {
  cancelManagedMurcottdStop,
  forgetManagedMurcottdEnvironment,
  forgetRedundantManagedMurcottdEnvironment,
  stopManagedMurcottdEnvironment
} from '../../../managed-server/lifecycle/murcottd-runtime-decommission'
import { getManagedMurcottdRuntimeStatus } from '../../../managed-server/lifecycle/murcottd-runtime-status'
import { recoverManagedMurcottdEnvironment } from '../../../managed-server/lifecycle/murcottd-managed-recovery'
import { rollbackManagedMurcottdEnvironment } from '../../../managed-server/lifecycle/murcottd-managed-rollback'
import { updateManagedMurcottdEnvironment } from '../../../managed-server/lifecycle/murcottd-runtime-maintenance'
import { getMurcottdSshDeployment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import type {
  MurcottdManagedRestartResult,
  MurcottdManagedStaleLockReclaimRequest,
  MurcottdManagedStaleLockReclaimResult
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { restartManagedMurcottdEnvironment } from '../../../managed-server/lifecycle/murcottd-managed-launch-session'
import { forgetManagedMurcottdAutomaticFailures } from '../../../managed-server/lifecycle/murcottd-managed-loaded-state'
import { runManagedMurcottdStaleLockReclaim } from '../../../managed-server/lifecycle/murcottd-managed-stale-lock-reclaim'
import { clearLaunchSessionNote } from './runtime-environment-managed-tunnel'
import { forgetLaunchSessionVerdict } from '../../ssh/ssh-host-launch-session-note'
import {
  liftUserHoldsForServerAction,
  resumeRuntimeEnvironmentStatus
} from '../../ssh/ssh-host-user-disconnect'
import { releaseUnlinkedHostTransport } from '../../ssh/ssh-session-teardown'
import { forgetWslHostEnvironment } from '../../wsl/wsl-host-forget'
import type { ManagedServerActions } from '../../../runtime/hosts/management/managed-server-actions-registry'
import {
  retireRemovedRuntimeEnvironment,
  type RemovedServerStore
} from '../catalog/runtime-environment-removal-cleanup'

export type ManagedMurcottdActionOptions = {
  getUserDataPath: () => string
  getActiveEnvironmentId: () => string | null | undefined
  invalidateTransport: (environmentId: string) => Promise<void> | void
  clearHostServerNotes: (sshTargetId: string, environmentId: string) => void
  clearHostServerStatus: (sshTargetId: string) => void
  store: RemovedServerStore
}

export function createManagedMurcottdActions(
  options: ManagedMurcottdActionOptions
): ManagedServerActions {
  const userDataPath = options.getUserDataPath
  const unlinkPolicy = {
    isActiveEnvironment: (environmentId: string) =>
      options.getActiveEnvironmentId() === environmentId,
    retireLocalState: (environmentId: string) =>
      retireRemovedRuntimeEnvironment(
        environmentId,
        options.invalidateTransport,
        options.store,
        userDataPath()
      ),
    releaseHostTransport: releaseUnlinkedHostTransport
  }
  return {
    status: (selector, options) =>
      getManagedMurcottdRuntimeStatus(userDataPath(), selector, undefined, options),
    update: (selector, force, pastLiveTerminals, endInProcessTerminals) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        const result = await updateManagedMurcottdEnvironment(userDataPath(), {
          selector,
          force,
          ...(pastLiveTerminals ? { pastLiveTerminals } : {}),
          ...(endInProcessTerminals === true ? { endInProcessTerminals } : {})
        })
        if (result.outcome === 'updated') {
          await options.invalidateTransport(result.environment.id)
        }
        if (result.outcome !== 'deferred') {
          const targetId = getMurcottdSshDeployment(result.environment)?.sshTargetId
          if (targetId) {
            options.clearHostServerNotes(targetId, result.environment.id)
          }
        }
        return result
      }),
    rollback: (selector) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        const result = await rollbackManagedMurcottdEnvironment(userDataPath(), { selector })
        if (result.outcome === 'rolled-back') {
          await options.invalidateTransport(result.environment.id)
        }
        return result
      }),
    recover: (selector, acceptChangedState) =>
      asExplicitServerAction(userDataPath(), selector, async () => {
        const result = await recoverManagedMurcottdEnvironment(userDataPath(), {
          selector,
          acceptChangedState: acceptChangedState === true
        })
        if (result.outcome === 'recovered' && result.activeVersion) {
          await options.invalidateTransport(result.environment.id)
        }
        return result
      }),
    stop: async (selector) => {
      const result = await stopManagedMurcottdEnvironment(
        userDataPath(),
        { selector },
        unlinkPolicy
      )
      if (result.outcome === 'unlinked') {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    },
    cancelStop: async (selector) => await cancelManagedMurcottdStop(userDataPath(), { selector }),
    forget: async (selector) => {
      const wslHost = await forgetWslHostEnvironment(userDataPath(), selector, unlinkPolicy)
      if (wslHost) {
        return wslHost
      }
      const result = await forgetManagedMurcottdEnvironment(
        userDataPath(),
        { selector },
        unlinkPolicy
      )
      if (result.outcome === 'forgotten' && result.sshTargetId) {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    },
    forgetRedundant: async (selector) => {
      const result = await forgetRedundantManagedMurcottdEnvironment(
        userDataPath(),
        { selector },
        unlinkPolicy
      )
      if (result.outcome === 'forgotten' && result.sshTargetId) {
        options.clearHostServerStatus(result.sshTargetId)
      }
      return result
    }
  }
}

export async function restartManagedMurcottd(
  options: ManagedMurcottdActionOptions,
  selector: string
): Promise<MurcottdManagedRestartResult> {
  return asExplicitServerAction(options.getUserDataPath(), selector, async () => {
    const result = await restartManagedMurcottdEnvironment(options.getUserDataPath(), selector)
    if (result.outcome === 'restarted') {
      await reconnectRestartedManagedMurcottd(options, result.environmentId)
    }
    return result
  })
}

export async function reclaimManagedMurcottdStaleLock(
  options: ManagedMurcottdActionOptions,
  selector: string,
  request: MurcottdManagedStaleLockReclaimRequest
): Promise<MurcottdManagedStaleLockReclaimResult> {
  const result = await runManagedMurcottdStaleLockReclaim(
    options.getUserDataPath(),
    selector,
    request
  )
  // Reconnect also replaces stale-lock feedback when no process had started.
  if (result.status === 'reclaimed') {
    await reconnectRestartedManagedMurcottd(options, result.environmentId)
  }
  return result
}

async function reconnectRestartedManagedMurcottd(
  options: ManagedMurcottdActionOptions,
  environmentId: string
): Promise<void> {
  await options.invalidateTransport(environmentId)
  const environment = await resolveEnvironment(options.getUserDataPath(), environmentId)
  const targetId = getMurcottdSshDeployment(environment)?.sshTargetId
  if (targetId) {
    options.clearHostServerNotes(targetId, environmentId)
    forgetLaunchSessionVerdict(targetId)
    clearLaunchSessionNote(targetId, environmentId)
  }
}

/** A user's Update, Rollback, Recover or Restart is a Connect: it re-arms automatic starts and lifts a Disconnect. */
async function asExplicitServerAction<T>(
  userDataPath: string,
  selector: string,
  action: () => Promise<T>
): Promise<T> {
  let lifted: string[] = []
  try {
    const environment = await resolveEnvironment(userDataPath, selector)
    forgetManagedMurcottdAutomaticFailures(userDataPath, environment.id)
    lifted = await liftUserHoldsForServerAction(environment)
  } catch {
    // An unknown selector fails in the action itself with its own error.
  }
  try {
    // `action` includes its transport invalidation, so resumed status never probes the old transport.
    return await action()
  } finally {
    await resumeLiftedStatus(lifted)
  }
}

async function resumeLiftedStatus(environmentIds: readonly string[]): Promise<void> {
  try {
    await resumeRuntimeEnvironmentStatus(environmentIds)
  } catch (error) {
    // A server removed during the action has no status to resume; keep the action's own result.
    console.warn('[managed-murcottd] Could not resume status after an explicit action:', error)
  }
}
