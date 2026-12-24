// Target claims preserve environment identity so interrupted deploys resume the same registration.
import { murcottdRecoveryRefusalError } from '../activation/murcottd-launch-blocked'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { randomUUID } from 'node:crypto'
import { assertRuntimeEnvironmentNotReconciling } from '../../../shared/remote-runtime/host-catalog/runtime-environment-reconciliation-record'
import { listEnvironments } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { addManagedMurcottdEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-managed-murcottd-store'
import {
  getMurcottdSshDeployment,
  redactRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  MURCOTTD_MANAGED_REMOTE_PORT,
  type MurcottdManagedDeferral,
  type MurcottdManagedDeployResult
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { getManagedMurcottdFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-murcottd-ssh-owner'
import { runTargetLifecycle } from '../../ipc/ssh/ssh-target-lifecycle-queue'
import { materializeMurcottdArtifact } from '../../murcottd/artifact-slots/murcottd-artifact-materializer'
import {
  closeMurcottdManagedTunnel,
  ensureMurcottdManagedTunnel,
  startMurcottdManagedTunnel
} from './murcottd-managed-tunnel'
import { recoverInterruptedMurcottdActivation } from '../activation/murcottd-activation-recovery'
import { wakeAlreadyActiveMurcottd } from './murcottd-already-active-wake'
import { readMurcottdActivationRecord } from '../activation/murcottd-activation-record-store'
import {
  resolveMurcottdRemoteContext,
  type MurcottdRemoteContext
} from '../install/murcottd-remote-context'
import { deployMurcottd } from '../install/murcottd-remote-deploy'
import { holdWslForSshUpgrade } from '../../wsl/execution/wsl-ssh-upgrade-hold'
import {
  adoptRunningMurcottdVersion,
  type MurcottdRunningAdoption
} from '../activation/murcottd-running-version-adoption'
import { readLocalFullVersion } from '../install/remote-versioned-install'

import { MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE } from '../activation/murcottd-installed-activation'
import { pruneManagedMurcottdVersions } from './murcottd-managed-version-gc'
import { tunneledMurcottdPairingCode } from './murcottd-tunneled-pairing'
import { resolveMurcottdMigrationFence } from '../../ssh/migration-source/murcottd-migration-source-fence'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { findCollidingEnvironmentName } from '../../../shared/remote-runtime/host-catalog/runtime-environment-name-collision'
import { deployedMurcottdTunnelChecks } from './murcottd-managed-tunnel-identity'
import {
  isForceableMurcottdDeferral,
  managedMurcottdDeployPolicy,
  managedMurcottdSlot,
  probeManagedMurcottdReadiness,
  requireManagedMurcottdInfrastructure
} from './murcottd-managed-runtime-context'

export async function createManagedMurcottdEnvironment(
  userDataPath: string,
  args: {
    name: string
    sshTargetId: string
    force?: boolean
    signal?: AbortSignal
    migration?: boolean
  }
): Promise<MurcottdManagedDeployResult> {
  return runTargetLifecycle(args.sshTargetId, async () => {
    const { connectionManager, targetStore, claims } = requireManagedMurcottdInfrastructure()
    const environmentId =
      getManagedMurcottdFenceEnvironmentId(targetStore.getTarget(args.sshTargetId)) ?? randomUUID()
    // Duplicate/name checks before an add: a crash-zeroed list (#18766) must read as empty here.
    const environments = await listEnvironments(userDataPath, { recoverBlankStore: true })
    const registered = environments.find((entry) => entry.id === environmentId)
    if (registered) {
      assertRuntimeEnvironmentNotReconciling(registered)
      if (getMurcottdSshDeployment(registered)?.sshTargetId !== args.sshTargetId) {
        throw new Error('The SSH target is owned by a server that is not deployed on it.')
      }
    }
    const namesake = findCollidingEnvironmentName(
      environments.filter((entry) => entry.id !== environmentId),
      args.name
    )
    if (namesake) {
      throw new Error(`A server named "${namesake.name}" already exists.`)
    }
    const current = targetStore.getTarget(args.sshTargetId)
    if (args.migration) {
      assertMigrationFence(userDataPath, current, environmentId, args.name)
    }
    const claimed = claims.claim(args.sshTargetId, environmentId, {
      ...(args.migration ? {} : { deployName: args.name }),
      ownerRecorded:
        Boolean(args.migration) || Boolean(current?.murcottdProvisioning) || Boolean(registered)
    })
    await claims.flush(args.signal)
    const targetGeneration = claimed.generation
    if (targetGeneration === undefined) {
      throw new Error(
        'The SSH registration for this host’s Murcott server has no durable generation.'
      )
    }
    if (
      registered &&
      getMurcottdSshDeployment(registered)?.sshTargetGeneration !== targetGeneration
    ) {
      throw new Error('The saved Murcott server for this host has a stale SSH target generation.')
    }
    let environmentRegistered = false
    try {
      const connection = await connectionManager.connect(claimed)
      let context = await resolveMurcottdRemoteContext(claimed, connection, args.signal)
      const slot = managedMurcottdSlot(context, MURCOTTD_MANAGED_REMOTE_PORT, args.signal)
      const recovery = await recoverInterruptedMurcottdActivation(slot)
      if (recovery.outcome === 'pending' || recovery.outcome === 'refused') {
        // A guard refusal keeps its verdict, so a lasting one ends the retry ladder.
        throw murcottdRecoveryRefusalError(recovery)
      }
      if (recovery.outcome === 'recovered') {
        context = { ...context, activationRecord: await readMurcottdActivationRecord(slot) }
      }
      if (registered) {
        environmentRegistered = true
        const current = await ensureMurcottdManagedTunnel(userDataPath, registered.id)
        const activeVersion = context.activationRecord.active
        if (!activeVersion) {
          throw new Error('This host’s Murcott server has no active runtime version.')
        }
        return {
          outcome: 'already-current',
          environment: redactRuntimeEnvironment(current),
          activeVersion
        }
      }
      const localMurcottdDir = await materializeMurcottdArtifact(context.serverTarget, {
        signal: args.signal
      })
      // Adopt before upload: only the paired incumbent can count terminals; redeploy would defer.
      const localVersion = readLocalFullVersion(localMurcottdDir)
      const adopted = args.force
        ? null
        : await adoptRunningMurcottdVersion(slot, context.activationRecord, localVersion)
      const { active } = context.activationRecord
      if (!adopted && !args.force && active && active !== localVersion) {
        // Wake may observe a peer's changed record; census admission must use that same record.
        context = { ...context, activationRecord: await readMurcottdActivationRecord(slot) }
      }
      const serving: DeployedMurcottd | MurcottdManagedDeferral =
        adopted ??
        (await deployOwnMurcottd(context, { ...slot, conn: connection }, localMurcottdDir, args))
      if ('outcome' in serving) {
        return serving
      }
      // Read the bound port: the preferred port may belong to another host process.
      const tunnel = deployedMurcottdTunnelChecks(serving.readiness, serving.reprobe)
      const localPort = await startMurcottdManagedTunnel(
        environmentId,
        claimed,
        connection,
        tunnel.remotePort,
        { ...tunnel, preferredPort: MURCOTTD_MANAGED_REMOTE_PORT }
      )
      const environment = await addManagedMurcottdEnvironment(userDataPath, {
        id: environmentId,
        name: args.name,
        pairingCode: tunneledMurcottdPairingCode(tunnel.readiness(), localPort),
        murcottdDeployment: {
          sshTargetId: claimed.id,
          sshTargetGeneration: targetGeneration,
          localPort,
          remotePort: MURCOTTD_MANAGED_REMOTE_PORT
        }
      })
      environmentRegistered = true
      return {
        outcome: serving.created ? 'created' : 'already-current',
        environment: redactRuntimeEnvironment(environment),
        activeVersion: serving.version
      }
    } finally {
      if (!environmentRegistered) {
        await closeMurcottdManagedTunnel(environmentId).catch(() => undefined)
      }
    }
  })
}

type DeployedMurcottd = MurcottdRunningAdoption & { created?: true }

async function deployOwnMurcottd(
  context: MurcottdRemoteContext<SshTarget>,
  slot: ReturnType<typeof managedMurcottdSlot>,
  localMurcottdDir: string,
  args: { force?: boolean; signal?: AbortSignal }
): Promise<DeployedMurcottd | MurcottdManagedDeferral> {
  // Windows can idle out a loopback WSL distro mid-upload; keep it running for this deploy.
  const hold = await holdWslForSshUpgrade(context, args.signal)
  try {
    return await deployHeldMurcottd(context, slot, localMurcottdDir, args)
  } finally {
    hold?.release()
  }
}

async function deployHeldMurcottd(
  context: MurcottdRemoteContext<SshTarget>,
  slot: ReturnType<typeof managedMurcottdSlot>,
  localMurcottdDir: string,
  args: { force?: boolean; signal?: AbortSignal }
): Promise<DeployedMurcottd | MurcottdManagedDeferral> {
  const appVersion = getAppEnvironment().getVersion()
  const deployResult = await deployMurcottd({
    ...slot,
    localMurcottdDir,
    target: context.serverTarget,
    ...managedMurcottdDeployPolicy(context, appVersion, args.force ? 'force' : 'connect'),
    force: args.force,
    appVersion
  })
  if (deployResult.outcome === 'installed-not-activated') {
    return {
      outcome: 'deferred',
      candidateVersion: deployResult.fullVersion,
      code: deployResult.code,
      reason: deployResult.reason,
      ...(deployResult.liveTerminals !== undefined
        ? { liveTerminals: deployResult.liveTerminals }
        : {}),
      forceable:
        isForceableMurcottdDeferral(deployResult) ||
        deployResult.code === MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE
    }
  }
  if (deployResult.outcome === 'already-active') {
    await wakeAlreadyActiveMurcottd(slot)
  }
  const reprobe = () =>
    probeManagedMurcottdReadiness(context, localMurcottdDir, deployResult.fullVersion, args.signal)
  const readiness = await reprobe()
  await pruneManagedMurcottdVersions({
    slot,
    serverTarget: context.serverTarget,
    activeVersion: deployResult.fullVersion,
    readiness
  })
  return {
    version: deployResult.fullVersion,
    readiness,
    reprobe,
    ...(deployResult.outcome === 'already-active' ? {} : { created: true as const })
  }
}

function assertMigrationFence(
  userDataPath: string,
  target: SshTarget | undefined,
  environmentId: string,
  name: string
): void {
  const fence = target ? resolveMurcottdMigrationFence(userDataPath, target) : null
  if (
    fence?.state !== 'fenced' ||
    fence.cutover.destinationEnvironmentId !== environmentId ||
    fence.cutover.destinationName !== name
  ) {
    throw new Error('murcottd_migration_fence_required')
  }
}
