/** Reuse SSH update admission: keep newer, rolled-back or launch-rejected incumbents serving; fenced activation replans before committing. */
import {
  MURCOTTD_HOST_NEWER_DEFERRAL_CODE,
  MURCOTTD_UPDATE_WSL_MOVE_RUNNING_CODE,
  type WslHostDeferredUpdate,
  type WslHostPastLiveTerminals
} from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { refuseMurcottdHostDowngrade } from '../../managed-server/activation/murcottd-host-version-admission'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { MurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record'
import { readMurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record-store'
import { readMurcottdActivationTransaction } from '../../managed-server/activation/murcottd-activation-transaction-store'
import { isWaitingMurcottdUpdateDeferral } from '../../managed-server/lifecycle/murcottd-managed-auto-update'
import {
  managedMurcottdUpdateForce,
  murcottdUpdateSkipRefusal,
  planMurcottdUpdateForIntent,
  type ManagedMurcottdAutoUpdatePlan,
  type MurcottdUpdateIntent
} from '../../managed-server/lifecycle/murcottd-managed-update-decision'
import {
  murcottdUpdateFailureThisLaunch,
  recordMurcottdUpdateFailedThisLaunch,
  type MurcottdUpdateFailure,
  type MurcottdUpdateFailureHost
} from '../../managed-server/lifecycle/murcottd-managed-update-failure-memory'
import { MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE } from '../../managed-server/activation/murcottd-installed-activation'
import {
  murcottdSlotDir,
  slotProvenStopped,
  type MurcottdSlotOptions
} from '../../managed-server/activation/murcottd-recovery-slot'
import { adoptRunningMurcottdVersion } from '../../managed-server/activation/murcottd-running-version-adoption'
import type { WslMurcottdLaunch } from './wsl-murcottd-launch-contract'
import type { MurcottdUpdateForce } from '../../managed-server/activation/murcottd-update-plan'
import {
  isForceableMurcottdDeferral,
  managedMurcottdDeployPolicy
} from '../../managed-server/lifecycle/murcottd-managed-runtime-context'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'

type WslMurcottdReadyLaunch = Extract<WslMurcottdLaunch, { outcome: 'ready' }>

export type WslMurcottdUpdateAdmission =
  | {
      action: 'serve'
      version: string
      readiness: ServeReadiness
      deferredUpdate: WslHostDeferredUpdate | null
    }
  /** Another run holds the host fence; a later connect adopts or deploys. */
  | { action: 'defer'; deferredUpdate: WslHostDeferredUpdate }
  /** Deploy this app's build on this record. */
  | { action: 'deploy'; record: MurcottdActivationRecord }

export async function admitWslMurcottdUpdate(args: {
  slot: MurcottdSlotOptions
  record: MurcottdActivationRecord
  candidateVersion: string
  appVersion: string
  host: MurcottdUpdateFailureHost
  intent: MurcottdUpdateIntent
  /** A project move to this distro runs here: a redeploy would cut it off, even when forced. */
  moveRunning?: boolean
}): Promise<WslMurcottdUpdateAdmission> {
  const { record, candidateVersion, appVersion } = args
  const incumbent = record.active
  if (!incumbent) {
    return { action: 'deploy', record }
  }
  const failure = murcottdUpdateFailureThisLaunch(args.host)
  const plan = planMurcottdUpdateForIntent(args.intent, {
    record,
    candidateVersion,
    appVersion,
    failedBefore: failure !== null
  })
  const heldForMove = args.moveRunning === true && plan.action === 'update'
  if (!heldForMove && (plan.action !== 'skip' || plan.reason === 'current')) {
    return { action: 'deploy', record }
  }
  const adopted = await adoptRunningMurcottdVersion(args.slot, record, candidateVersion).catch(
    async (error: unknown) => {
      // An incumbent proven dead and unable to start has nothing to keep serving; deploy re-plans (#52171).
      const dir = (version: string): string => murcottdSlotDir(args.slot, version)
      const stopped = await slotProvenStopped(args.slot, dir(incumbent), [
        dir(candidateVersion)
      ]).catch(() => false)
      if (!stopped) {
        throw error
      }
      return null
    }
  )
  if (!adopted) {
    // Nothing active any more: deploy on the record the wake read; its fenced admission re-plans.
    return { action: 'deploy', record: await readMurcottdActivationRecord(args.slot) }
  }
  if ('outcome' in adopted) {
    const { candidateVersion: version, code, reason, forceable } = adopted
    return {
      action: 'defer',
      deferredUpdate: { candidateVersion: version, code, reason, forceable: forceable === true }
    }
  }
  return {
    action: 'serve',
    version: adopted.version,
    readiness: adopted.readiness,
    deferredUpdate:
      adopted.version === candidateVersion
        ? null
        : heldForMove
          ? {
              candidateVersion,
              code: MURCOTTD_UPDATE_WSL_MOVE_RUNNING_CODE,
              reason:
                'A project is moving to this WSL host; its server updates once the move finishes.',
              forceable: false
            }
          : skippedUpdateHint(plan, failure, record, candidateVersion, appVersion)
  }
}

/** The launch an admission ends in, or the record to deploy on. */
export async function admitWslMurcottdLaunch(
  args: Parameters<typeof admitWslMurcottdUpdate>[0],
  distro: string,
  readyLaunch: (serving: {
    fullVersion: string
    readiness: ServeReadiness
  }) => Promise<WslMurcottdReadyLaunch>
): Promise<WslMurcottdLaunch | MurcottdActivationRecord> {
  const admission = await admitWslMurcottdUpdate(args)
  if (admission.action === 'deploy') {
    return admission.record
  }
  if (admission.action === 'defer') {
    return { outcome: 'deferred', distro, ...admission.deferredUpdate }
  }
  const ready = await readyLaunch({
    fullVersion: admission.version,
    readiness: admission.readiness
  })
  return admission.deferredUpdate ? { ...ready, deferredUpdate: admission.deferredUpdate } : ready
}

/** Offer Update/Force for retriable host deferrals; newer hosts get no hint because Update cannot change that refusal. */
function skippedUpdateHint(
  plan: ManagedMurcottdAutoUpdatePlan,
  failure: MurcottdUpdateFailure | null,
  record: MurcottdActivationRecord,
  candidateVersion: string,
  appVersion: string
): WslHostDeferredUpdate | null {
  if (plan.action !== 'skip') {
    return null
  }
  if (plan.reason === 'failed-before' && failure) {
    return { candidateVersion, ...failure, forceable: true }
  }
  const refusal =
    plan.reason === 'rolled-back'
      ? murcottdUpdateSkipRefusal(plan, record, candidateVersion, appVersion)
      : null
  return refusal
    ? {
        candidateVersion,
        code: MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE,
        reason: refusal,
        forceable: true
      }
    : null
}

/** Do not retry rejected/thrown incumbent updates this launch, matching SSH. Waits/policy refusals never attempted activation and record no failure. */
export function recordWslMurcottdUpdateFailure(
  host: MurcottdUpdateFailureHost,
  incumbentVersion: string | null,
  failure: MurcottdUpdateFailure | null
): void {
  if (incumbentVersion && failure) {
    recordMurcottdUpdateFailedThisLaunch(host, failure)
  }
}

export function wslMurcottdDeferralFailure(deployed: {
  code: string
  reason: string
}): MurcottdUpdateFailure | null {
  return isWaitingMurcottdUpdateDeferral(deployed.code) ||
    deployed.code === MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE
    ? null
    : { code: deployed.code, reason: deployed.reason }
}

/** A policy refusal over a host a newer Murcott runs gets its own code: an Update cannot pass it. */
export async function wslMurcottdDeferralCode(
  slot: MurcottdSlotOptions,
  deployed: { code: string; fullVersion: string },
  appVersion: string
): Promise<string> {
  if (deployed.code !== MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE) {
    return deployed.code
  }
  const record = await readMurcottdActivationRecord(slot).catch(() => null)
  return record && refuseMurcottdHostDowngrade(record, deployed.fullVersion, appVersion)
    ? MURCOTTD_HOST_NEWER_DEFERRAL_CODE
    : deployed.code
}

/** The record only once the incumbent is back and no journal awaits recovery; else null. */
export async function readRestoredWslMurcottdRecord(
  slot: MurcottdSlotOptions,
  incumbent: string
): Promise<MurcottdActivationRecord | null> {
  // Unreadable transaction state proves no restoration; preserve the rejection.
  if (await readMurcottdActivationTransaction(slot).catch(() => true)) {
    return null
  }
  const record = await readMurcottdActivationRecord(slot).catch(() => null)
  return record?.active === incumbent ? record : null
}

/**
 * Passing live terminals stays an Update (its admission keeps refusing a newer Murcott's host) and
 * passes only a counted census; only a confirmed Update anyway passes an uncounted one, and plain
 * Force defers that back to the confirm.
 */
export function wslMurcottdDeployForce(
  intent: MurcottdUpdateIntent,
  pastLiveTerminals: WslHostPastLiveTerminals | undefined
): MurcottdUpdateForce | undefined {
  if (pastLiveTerminals) {
    return managedMurcottdUpdateForce({ pastLiveTerminals })
  }
  return intent === 'force' ? 'live-terminals' : undefined
}

/** SSH's deploy policy for this intent, with the force passing live terminals implies. */
export function wslMurcottdDeployPolicy(
  ...[context, appVersion, intent, pastLiveTerminals]: Parameters<
    typeof managedMurcottdDeployPolicy
  >
): ReturnType<typeof managedMurcottdDeployPolicy> & { force: MurcottdUpdateForce | undefined } {
  return {
    ...managedMurcottdDeployPolicy(context, appVersion, intent, pastLiveTerminals),
    force: wslMurcottdDeployForce(intent, pastLiveTerminals)
  }
}

/** A deferred deploy as the host row shows it, with whether its census counted no chats. */
export async function wslMurcottdDeferredUpdate(
  slot: MurcottdSlotOptions,
  deployed: { code: string; reason: string; fullVersion: string; forceable?: true },
  appVersion: string,
  incumbent: { version: string | null; census: MurcottdTerminalCensus | undefined }
): Promise<WslHostDeferredUpdate> {
  return {
    candidateVersion: deployed.fullVersion,
    code: await wslMurcottdDeferralCode(slot, deployed, appVersion),
    reason: deployed.reason,
    incumbentVersion: incumbent.version,
    forceable:
      isForceableMurcottdDeferral(deployed) ||
      deployed.code === MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE,
    // Only a counted zero lets passing live terminals proceed; older servers report no chat count.
    ...(incumbent.census?.chatSessions === 0 ? { countedNoChats: true as const } : {}),
    ...(incumbent.census?.incumbentStopped ? { incumbentStopped: true as const } : {})
  }
}
