import {
  endMurcottdLaunchBlockStreaksOn,
  murcottdRecoveryRefusalError
} from '../../managed-server/activation/murcottd-launch-blocked'
import type { WslHostDeferredUpdate } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { WslMurcottdLaunch, WslMurcottdDeployOptions } from './wsl-murcottd-launch-contract'
/** D1/D2b/D8 reuse SSH installation, activation journals/fences and admission over wsl.exe. C5 pairs through the reported loopback port. */
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { MURCOTTD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import type { ServeReadiness } from '../../server/serve-readiness'
import { recoverInterruptedMurcottdActivation } from '../../managed-server/activation/murcottd-activation-recovery'
import { readMurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record-store'
import { materializeMurcottdArtifact } from '../../murcottd/artifact-slots/murcottd-artifact-materializer'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import { murcottdBoundPort } from '../../managed-server/lifecycle/murcottd-managed-bound-port'
import { managedMurcottdSlot } from '../../managed-server/lifecycle/murcottd-managed-runtime-context'
import { isWaitingMurcottdUpdateDeferral } from '../../managed-server/lifecycle/murcottd-managed-auto-update'
import { clearMurcottdUpdateFailedThisLaunch } from '../../managed-server/lifecycle/murcottd-managed-update-failure-memory'
import type { MurcottdUpdateIntent } from '../../managed-server/lifecycle/murcottd-managed-update-decision'
import type { MurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record'
import { errorMessage } from '../../../shared/errors/error-message'
import { pruneWslMurcottdVersionsUntilClean } from './wsl-murcottd-version-gc-memo'
import { pruneSupersededMurcottdCandidates } from '../../managed-server/lifecycle/murcottd-managed-version-gc'
import { wakeAlreadyActiveMurcottd } from '../../managed-server/lifecycle/murcottd-already-active-wake'
import { MurcottdActiveReadinessError } from '../../managed-server/activation/murcottd-active-readiness'
import { WslDistroNotRunningError } from './wsl-murcottd-connection-errors'
import { refuseUninstalled } from './wsl-murcottd-install-refusal'
import {
  deployMurcottd,
  type MurcottdDeployOptions
} from '../../managed-server/install/murcottd-remote-deploy'
import { isWslMoveUnderwayOnHost } from '../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves'
import { readLocalFullVersion } from '../../managed-server/install/remote-versioned-install'
import { createWslDistroHolder } from '../discovery/wsl-distro-holder'

import {
  defaultWslMurcottdEnvironmentId,
  wslMurcottdHostTarget
} from './wsl-murcottd-environment-id'
import { readWslDistroRegistryIdShared } from '../discovery/wsl-distro-registry-id'
import type { WslMurcottdHostTarget } from './wsl-murcottd-host-target'
import { createWslMurcottdHostTransport } from './wsl-murcottd-host-transport'
import { holdWslDistroWithContext } from './wsl-murcottd-held-context'
import { deployWslMurcottdWithOneFence } from './wsl-murcottd-one-fence-deploy'
import { removeFailedFreshWslMurcottdInstall } from './wsl-murcottd-failed-install-removal'
import {
  probeWslActiveMurcottd,
  readWslMurcottdPid,
  type WslMurcottdLaunchMode
} from './wsl-murcottd-active-probe'
import { relaunchAsWslHost } from './wsl-murcottd-host-relaunch'
import { wslMurcottdConnectStateHints } from './wsl-murcottd-connect-state-snapshot'
import { readWslMurcottdIncumbent, type WslMurcottdIncumbent } from './wsl-murcottd-incumbent'
import { adoptUnrecordedWslMurcottd } from './wsl-murcottd-instance-adoption'
import {
  admitWslMurcottdLaunch,
  readRestoredWslMurcottdRecord,
  recordWslMurcottdUpdateFailure,
  wslMurcottdDeferredUpdate,
  wslMurcottdDeferralFailure,
  wslMurcottdDeployPolicy
} from './wsl-murcottd-update-admission'
import { withOwnBuildLaunchEnv } from './wsl-murcottd-own-build-launch-env'
import { WSL_NODE_RUNTIME_DOWNLOAD_BUDGET } from '../execution/wsl-node-runtime-download-budget'

/** Until the persisted deployment record (C7) assigns one, the environment is keyed per distro. */
export { defaultWslMurcottdEnvironmentId }
const userDataPath = (): string => getAppEnvironment().getPath('userData')

export async function deployAndLaunchWslMurcottd(
  distro: string,
  options: WslMurcottdDeployOptions = {}
): Promise<WslMurcottdLaunch> {
  const name = distro.trim()
  if (!name) {
    throw new Error('A WSL distro name is required')
  }
  const target = wslMurcottdHostTarget(name, options)
  const conn = options.createTransport?.(target) ?? createWslMurcottdHostTransport({ target })
  try {
    return await launchOverTransport(name, target, conn, options)
  } finally {
    conn.dispose?.()
  }
}

async function launchOverTransport(
  name: string,
  target: WslMurcottdHostTarget,
  transport: MurcottdHostTransport,
  options: WslMurcottdDeployOptions
): Promise<WslMurcottdLaunch> {
  const { signal } = options
  let ownBuildVersion: string | null = null
  // Set by the serving probe; readyLaunch reads the pid itself for any other version.
  let probed: { fullVersion: string; pid: number | null } | null = null
  const conn = withOwnBuildLaunchEnv(transport, () => ownBuildVersion)
  // Acquire a holder before launch or WSL can idle-stop murcottd's distro.
  const holder = options.holder ?? createWslDistroHolder({ userDataPath: userDataPath() })
  // Read GUID alongside deploy; failure leaves the record without one.
  const distroId = (options.readRegistryId ?? readWslDistroRegistryIdShared)(name).catch(() => null)
  // No starting-distro stage: the Add boots a cold distro and says so before this; holding one never boots it.
  const first = await holdWslDistroWithContext(name, target, conn, holder, options)
  const { connectState, launchIdentity } = first
  let context = first.context
  const hints = wslMurcottdConnectStateHints(connectState, context.activationRecord)
  const slot = managedMurcottdSlot(context, MURCOTTD_MANAGED_REMOTE_PORT, signal)
  const recovery = await recoverInterruptedMurcottdActivation(slot, connectState ?? undefined)
  if (recovery.outcome === 'pending' || recovery.outcome === 'refused') {
    // A guard refusal keeps its verdict, so a lasting one ends the retry ladder.
    throw murcottdRecoveryRefusalError(recovery)
  }
  if (recovery.outcome === 'recovered') {
    context = { ...context, activationRecord: await readMurcottdActivationRecord(slot) }
  }
  // Adopt unrecorded murcottd before deploy/wake or its instance lock blocks launch.
  const adoption = await adoptUnrecordedWslMurcottd(
    slot,
    context.activationRecord,
    undefined,
    hints.instanceLock(context.activationRecord)
  )
  if (adoption.outcome === 'adopted') {
    context = { ...context, activationRecord: adoption.record }
  }
  await refuseUninstalled(name, options, holder, launchIdentity, context)
  options.onStage?.('installing-server')
  const localMurcottdDir = await materializeMurcottdArtifact(context.serverTarget, {
    signal,
    trustVerificationRecord: true,
    ...(options.templateDir ? { templateDir: options.templateDir } : {})
  })
  const appVersion = getAppEnvironment().getVersion()
  const candidateVersion = readLocalFullVersion(localMurcottdDir)
  ownBuildVersion = candidateVersion
  const failureHost = { kind: 'wsl', id: target.id } as const
  const intent = options.intent ?? 'connect'
  const admit = (record: MurcottdActivationRecord, admitIntent: MurcottdUpdateIntent) =>
    admitWslMurcottdLaunch(
      {
        slot,
        record,
        candidateVersion,
        appVersion,
        host: failureHost,
        intent: admitIntent,
        moveRunning: isWslMoveUnderwayOnHost(userDataPath(), name)
      },
      name,
      readyLaunch
    )
  const admitted = await admit(context.activationRecord, intent)
  if ('outcome' in admitted) {
    return admitted
  }
  context = { ...context, activationRecord: admitted }
  const incumbentVersion = context.activationRecord.active
  // Only version changes need incumbent census; same-version connects deploy as no-ops.
  const incumbent: WslMurcottdIncumbent | null =
    incumbentVersion && incumbentVersion !== candidateVersion
      ? await (options.readIncumbent ?? readWslMurcottdIncumbent)({
          context,
          slot,
          paired: options.pairedOffer ?? null,
          candidateVersion
        })
      : null
  const deployOnce = (extra: Partial<MurcottdDeployOptions>) =>
    deployMurcottd({
      ...slot,
      conn,
      localMurcottdDir,
      target: context.serverTarget,
      ...wslMurcottdDeployPolicy(context, appVersion, intent, options.pastLiveTerminals),
      ...(incumbent
        ? {
            census: incumbent.census,
            recountCensus: incumbent.recount,
            releaseIncumbentAdmission: incumbent.releaseAdmission
          }
        : {}),
      appVersion,
      recordedNodeRuntimeProbe: true,
      localWslHost: true,
      nodeRuntimeDownload: WSL_NODE_RUNTIME_DOWNLOAD_BUDGET,
      onInstallLockWait: options.onInstallLockWait,
      ...extra
    }).catch((error: unknown) => {
      if (!signal?.aborted) {
        recordWslMurcottdUpdateFailure(failureHost, incumbentVersion, {
          code: 'murcottd_update_failed',
          reason: errorMessage(error)
        })
      }
      throw error
    })
  const { deployed, woken } = await deployWslMurcottdWithOneFence(
    slot,
    deployOnce,
    hints.deployPreRead(context.activationRecord)
  )
  if (deployed.outcome === 'installed-not-activated') {
    await removeFailedFreshWslMurcottdInstall(slot, deployed)
    const failure = wslMurcottdDeferralFailure(deployed)
    recordWslMurcottdUpdateFailure(failureHost, incumbentVersion, failure)
    const restored =
      incumbentVersion && failure
        ? await readRestoredWslMurcottdRecord(slot, incumbentVersion)
        : null
    if (restored) {
      // After rollback proof, serve the restored incumbent on this connect too.
      const retried = await admit(restored, 'connect')
      if ('outcome' in retried) {
        return retried
      }
    }
    const deferredUpdate = await wslMurcottdDeferredUpdate(slot, deployed, appVersion, {
      version: incumbentVersion,
      census: incumbent?.census
    })
    // Live-terminal deferrals keep the incumbent serving until Update/Force.
    if (
      incumbentVersion &&
      incumbent?.readiness &&
      isWaitingMurcottdUpdateDeferral(deployed.code) &&
      // Another client may have activated since census; refuse stale incumbent assumptions.
      (await readMurcottdActivationRecord(slot)).active === incumbentVersion
    ) {
      const serving = {
        fullVersion: incumbentVersion,
        readiness: incumbent.readiness
      }
      await pruneSupersededMurcottdCandidates(slot, context.serverTarget, deployed.fullVersion)
      return { ...(await readyLaunch(serving)), deferredUpdate }
    }
    const launchBlocked = incumbent?.launchBlocked
    return {
      outcome: 'deferred',
      distro: name,
      ...deferredUpdate,
      ...(launchBlocked ? { launchBlocked } : {})
    }
  }
  clearMurcottdUpdateFailedThisLaunch(failureHost)
  options.onStage?.('connecting')
  // A holder, not a let: control flow would not see the probe closure set it.
  const launch: { mode: WslMurcottdLaunchMode } = { mode: 'unknown' }
  const probe = async () => {
    const answer = await probeWslActiveMurcottd(
      context,
      localMurcottdDir,
      deployed.fullVersion,
      signal
    )
    probed = { fullVersion: deployed.fullVersion, pid: answer.pid }
    launch.mode = answer.launch
    return answer.readiness
  }
  let notWslHost: WslHostDeferredUpdate | null = null
  let readiness: ServeReadiness
  if (deployed.outcome === 'already-active') {
    // A stopped distro ended the active slot with it; the one-fence deploy already woke it.
    await (woken ? null : wakeAlreadyActiveMurcottd(slot))
    // Why once more: on a distro still booting, the murcottd the wake saw serving can exit before
    // the probe; that is a stopped slot to start, not a failed connect.
    readiness = await probe().catch(async (error: unknown) => {
      if (!(error instanceof MurcottdActiveReadinessError) || error.verdict !== 'exited') {
        throw error
      }
      // A `wsl --shutdown` during a no-boot connect must not be undone by this second wake.
      if (options.requireRunning && !(await options.requireRunning())) {
        throw new WslDistroNotRunningError(name)
      }
      await wakeAlreadyActiveMurcottd(slot)
      return probe()
    })
    // Started without the WSL host marker (#43632): restart it as one when no terminal or chat runs.
    if (launch.mode === 'other') {
      const relaunch = await relaunchAsWslHost({
        environmentId: target.id,
        context,
        slot,
        fullVersion: deployed.fullVersion,
        paired: options.pairedOffer ?? null,
        moveRunning: isWslMoveUnderwayOnHost(userDataPath(), name),
        readIncumbent: options.readIncumbent,
        reprobe: async () => ({ readiness: await probe(), launch: launch.mode })
      })
      if (!relaunch.ready) {
        return { outcome: 'deferred', distro: name, ...relaunch.deferredUpdate }
      }
      readiness = relaunch.readiness ?? readiness
      notWslHost = relaunch.deferredUpdate
    }
  } else {
    readiness = await probe()
  }
  await pruneWslMurcottdVersionsUntilClean(target.id, {
    slot,
    serverTarget: context.serverTarget,
    activeVersion: deployed.fullVersion,
    readiness
  })
  const ready = await readyLaunch({ fullVersion: deployed.fullVersion, readiness })
  return notWslHost ? { ...ready, deferredUpdate: notWslHost } : ready

  async function readyLaunch(serving: {
    fullVersion: string
    readiness: ServeReadiness
  }): Promise<Extract<WslMurcottdLaunch, { outcome: 'ready' }>> {
    // Every ready connect ends here, adopted or already serving included: the host serves.
    endMurcottdLaunchBlockStreaksOn(transport)
    // The serving probe already read it; an admission that serves an incumbent did not.
    const pid =
      probed?.fullVersion === serving.fullVersion
        ? probed.pid
        : await readWslMurcottdPid(context, serving.fullVersion, signal)
    return {
      outcome: 'ready',
      distro: name,
      distroId: await distroId,
      port: murcottdBoundPort(serving.readiness) ?? MURCOTTD_MANAGED_REMOTE_PORT,
      fullVersion: serving.fullVersion,
      pid,
      readiness: serving.readiness,
      ...launchIdentity,
      ...(adoption.outcome === 'adopted'
        ? { adoptedInstance: { version: adoption.version, pid: adoption.pid } }
        : {})
    }
  }
}
