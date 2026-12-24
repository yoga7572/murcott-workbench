import { writeMurcottdActivationRecord } from '../activation/murcottd-activation-record-store'
import type { MurcottdActivationRecoveryResult } from '../activation/murcottd-activation-recovery'
import type { MurcottdDecommissionRecoveryPlan } from './murcottd-decommission-transaction'
import {
  recoverFencedMurcottdStop,
  settleMurcottdDecommissionStop
} from './murcottd-decommission-stop'
import {
  murcottdLivenessProbeCommand,
  murcottdLivenessProvenExited,
  parseMurcottdLiveness
} from '../install/murcottd-remote-launch'
import { execMurcottdRemote } from '../install/murcottd-remote-runtime-control'
import {
  ensureMurcottdSlotServing,
  murcottdSlotDir,
  resolveMurcottdSlotIdentity,
  type MurcottdSlotOptions
} from '../activation/murcottd-recovery-slot'

/** Only proven exit clears an interrupted decommission journal. */
export async function reconcileMurcottdDecommission(
  options: MurcottdSlotOptions,
  plan: MurcottdDecommissionRecoveryPlan
): Promise<MurcottdActivationRecoveryResult> {
  if (plan.action === 'keep-serving') {
    const identity = await resolveMurcottdSlotIdentity(options, plan.version)
    return {
      outcome: 'recovered',
      resolution: 'restored-incumbent',
      activeVersion: plan.version,
      readiness: await ensureMurcottdSlotServing(options, identity)
    }
  }
  if (plan.action === 'resume-stop') {
    const settlement = await (plan.request.schemaVersion === 2
      ? recoverFencedMurcottdStop(options, plan.request)
      : settleMurcottdDecommissionStop(options, plan.request))
    if (settlement.state === 'unsettled') {
      return {
        outcome: 'refused',
        verdict: settlement.verdict,
        code: 'murcottd_recovery_decommission_unsettled',
        reason: settlement.reason
      }
    }
    if (settlement.state === 'withdrawn') {
      return reconcileMurcottdDecommission(options, {
        action: 'keep-serving',
        version: plan.request.version
      })
    }
    return reconcileMurcottdDecommission(options, {
      action: 'confirm-decommissioned',
      version: plan.request.version,
      record: plan.record
    })
  }
  // Live or unanswered slots retain the fence; only proven exit permits commit.
  const liveness = parseMurcottdLiveness(
    await execMurcottdRemote(
      options,
      murcottdLivenessProbeCommand(options.host, murcottdSlotDir(options, plan.version))
    )
  )
  if (!murcottdLivenessProvenExited(liveness)) {
    return {
      outcome: 'refused',
      verdict: liveness === 'LIVE' ? 'live' : 'unverifiable',
      code: 'murcottd_recovery_decommissioned_slot_not_exited',
      reason: `murcottd ${plan.version} is recorded as stopped but is ${liveness.toLowerCase()}.`
    }
  }
  if (plan.record) {
    await writeMurcottdActivationRecord(options, plan.record)
  }
  return { outcome: 'recovered', resolution: 'committed', activeVersion: null, readiness: null }
}
