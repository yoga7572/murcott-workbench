import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { redactRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import type {
  MurcottdManagedDeployResult,
  MurcottdManagedPastLiveTerminals
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'

import { materializeMurcottdArtifact } from '../../murcottd/artifact-slots/murcottd-artifact-materializer'
import { holdWslForSshUpgrade } from '../../wsl/execution/wsl-ssh-upgrade-hold'
import { wakeAlreadyActiveMurcottd } from './murcottd-already-active-wake'
import {
  clearManagedMurcottdUpdateDeferral,
  recordManagedMurcottdUpdateDeferral
} from './murcottd-managed-update-deferrals'

import {
  isForceableMurcottdDeferral,
  managedMurcottdSlot,
  probeManagedMurcottdReadiness,
  resolveLinkedMurcottdContext
} from './murcottd-managed-runtime-context'

import type { requireManagedMurcottdEnvironment } from './murcottd-managed-runtime-context'

import type { MurcottdRemoteContext } from '../install/murcottd-remote-context'
import { deployMurcottd } from '../install/murcottd-remote-deploy'
import type { MurcottdDeployOptions } from '../install/murcottd-remote-deploy'
import type { MurcottdUpdateForce } from '../activation/murcottd-update-plan'
import { MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE } from '../activation/murcottd-installed-activation'
import {
  pruneManagedMurcottdVersions,
  pruneSupersededMurcottdCandidates
} from './murcottd-managed-version-gc'

import { clearMurcottdUpdateFailedThisLaunch } from './murcottd-managed-update-failure-memory'
import {
  admitConfirmedIncumbent,
  admitMurcottdRecordForIntent,
  managedMurcottdUpdateForce
} from './murcottd-managed-update-decision'
import { collectManagedTerminalCensus } from './murcottd-terminal-census-client'
import { updateTerminalCounts } from '../activation/murcottd-fenced-stop'
import { refreshMaintainedMurcottdPairing } from './murcottd-maintenance-pairing-refresh'
import type { LifecycleArgs } from './murcottd-managed-lifecycle'
import {
  withManagedMurcottdLifecycle,
  followLaunchedServerPort
} from './murcottd-managed-lifecycle'

export async function updateManagedMurcottdEnvironment(
  userDataPath: string,
  args: LifecycleArgs & {
    force?: boolean
    pastLiveTerminals?: MurcottdManagedPastLiveTerminals
    endInProcessTerminals?: boolean
  }
): Promise<MurcottdManagedDeployResult> {
  const { pastLiveTerminals } = args
  // Update anyway keeps Update's version admission even if a caller also passed force.
  const intent = args.force && !pastLiveTerminals ? 'force' : 'update'
  return await withManagedMurcottdLifecycle(userDataPath, args.selector, async (managed) => {
    const admitIntent = admitMurcottdRecordForIntent(intent, getAppEnvironment().getVersion())
    // Checked under the host fence: another desktop may have activated a build since the confirm.
    const admitRecord: NonNullable<MurcottdDeployOptions['admitRecord']> = pastLiveTerminals
      ? admitConfirmedIncumbent(admitIntent, pastLiveTerminals.incumbentVersion)
      : admitIntent
    // A confirmed uncounted census needs full force, which still requires proof no daemon is running.
    const force = managedMurcottdUpdateForce(args)
    const result = await runManagedMurcottdUpdate(
      userDataPath,
      managed,
      await resolveLinkedMurcottdContext(managed.environment, managed.deployment, args.signal),
      { signal: args.signal, force, admitRecord }
    )
    // A completed manual update clears automatic failure suppression; deferred attempts do not.
    if (result.outcome !== 'deferred') {
      clearMurcottdUpdateFailedThisLaunch({ kind: 'ssh', id: managed.deployment.sshTargetId })
    }
    return result
  })
}

export async function runManagedMurcottdUpdate(
  userDataPath: string,
  { environment, deployment }: Awaited<ReturnType<typeof requireManagedMurcottdEnvironment>>,
  context: MurcottdRemoteContext,
  args: {
    force?: MurcottdUpdateForce
    signal?: AbortSignal
    localMurcottdDir?: string
    admitRecord?: MurcottdDeployOptions['admitRecord']
  }
): Promise<MurcottdManagedDeployResult> {
  const { signal } = args
  // Windows can idle out a loopback WSL distro mid-upload; keep it running for this update.
  const hold = await holdWslForSshUpgrade(context, signal)
  try {
    signal?.throwIfAborted()
    const { countFirst, ...recount } = updateTerminalCounts((options) =>
      collectManagedTerminalCensus(
        userDataPath,
        environment,
        context.activationRecord,
        undefined,
        options
      )
    )
    const census = await countFirst()
    const localMurcottdDir =
      args.localMurcottdDir ?? (await materializeMurcottdArtifact(context.serverTarget, { signal }))
    const slot = managedMurcottdSlot(context, deployment.remotePort, signal)
    const result = await deployMurcottd({
      ...slot,
      localMurcottdDir,
      target: context.serverTarget,
      census,
      ...recount,
      censusRecord: context.activationRecord,
      force: args.force,
      appVersion: getAppEnvironment().getVersion(),
      ...(args.admitRecord ? { admitRecord: args.admitRecord } : {})
    })
    if (result.outcome === 'installed-not-activated') {
      const deferral = {
        outcome: 'deferred' as const,
        candidateVersion: result.fullVersion,
        code: result.code,
        reason: result.reason,
        ...(result.liveTerminals !== undefined ? { liveTerminals: result.liveTerminals } : {}),
        // Force may override policy deferrals, including a newer host build.
        forceable:
          isForceableMurcottdDeferral(result) ||
          result.code === MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE
      }
      // Policy refusal is final for this host, not a transient update to retry.
      if (result.code !== MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE) {
        recordManagedMurcottdUpdateDeferral(environment.id, deferral, context.activationRecord)
      }
      await pruneSupersededMurcottdCandidates(slot, context.serverTarget, result.fullVersion)
      return deferral
    }
    clearManagedMurcottdUpdateDeferral(environment.id)
    const alreadyActive = result.outcome === 'already-active'
    const managed = { environmentId: environment.id, hostLabel: context.target.label }
    const started = alreadyActive && (await wakeAlreadyActiveMurcottd(slot, managed))
    const readiness = await probeManagedMurcottdReadiness(
      context,
      localMurcottdDir,
      result.fullVersion,
      signal
    )
    await pruneManagedMurcottdVersions({
      slot,
      serverTarget: context.serverTarget,
      activeVersion: result.fullVersion,
      readiness
    })
    const updated = await refreshMaintainedMurcottdPairing(userDataPath, environment.id, readiness)
    if (started || result.outcome !== 'already-active') {
      await followLaunchedServerPort(userDataPath, environment.id)
    }
    return {
      outcome: result.outcome === 'already-active' ? 'already-current' : 'updated',
      environment: redactRuntimeEnvironment(updated),
      activeVersion: result.fullVersion
    }
  } finally {
    hold?.release()
  }
}
