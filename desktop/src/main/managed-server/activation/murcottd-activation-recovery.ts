// Reconcile interrupted transactions to the recorded slot and state; retain the fence whenever ownership remains unproven.
import type { ServeReadiness } from '../../server/serve-readiness'
import {
  murcottdActivationTransactionRoot,
  planMurcottdTransactionRecovery,
  type MurcottdActivationTransaction
} from './murcottd-activation-transaction'
import { readMurcottdActivationTransaction } from './murcottd-activation-transaction-store'
import {
  readMurcottdActivationRecord,
  writeMurcottdActivationRecord
} from './murcottd-activation-record-store'
import {
  murcottdActivationFenceExists,
  withStaleMurcottdActivationRecoveryLock
} from './murcottd-activation-lock'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import {
  dataRootOwnerAdmission,
  ensureMurcottdSlotServing,
  murcottdSlotDir,
  resolveMurcottdSlotIdentity
} from './murcottd-recovery-slot'
import { reconcileMurcottdDecommission } from '../lifecycle/murcottd-decommission-recovery'
import { recoverFencedMurcottdStop } from '../lifecycle/murcottd-decommission-stop'
import {
  recoverMurcottdIncumbent,
  type MurcottdIncumbentRecoveryOptions
} from './murcottd-incumbent-recovery'
import type { MurcottdManagedRefusal } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { resumeInterruptedMurcottdCandidate } from './murcottd-interrupted-candidate-resume'
import { errorMessage } from '../../../shared/errors/error-message'
import { isMurcottdLaunchFailure } from './murcottd-launch-failure'
import {
  clearMurcottdActivationFailure,
  lastMurcottdActivationFailure
} from './murcottd-activation-failure-note'
import {
  MURCOTTD_RECOVERY_LAUNCH_BLOCKED_CODE,
  endMurcottdLaunchBlockStreak,
  MurcottdLaunchBlockedError,
  murcottdLaunchBlockStreakKey,
  retryMurcottdLaunchBlock,
  murcottdLaunchBlockedReason
} from './murcottd-launch-blocked'

export type MurcottdActivationRecoveryResult =
  | { outcome: 'none' }
  | { outcome: 'pending'; code: string; reason: string }
  | {
      outcome: 'recovered'
      resolution: 'committed' | 'restored-incumbent'
      activeVersion: string | null
      readiness: ServeReadiness | null
    }
  /** A launch failure behind an unverifiable refusal still ended a run. */
  | (MurcottdManagedRefusal & {
      launchFailure?: Error
      /** The slot guard's refusal, so callers' retry ladders read its verdict instead of retrying it. */
      launchBlocked?: MurcottdLaunchBlockedError
    })

type MurcottdActivationRecoveryOptions = MurcottdIncumbentRecoveryOptions

export const MURCOTTD_RECOVERY_UNVERIFIABLE_CODE = 'murcottd_recovery_unverifiable'

/** Both pre-fence answers, read moments ago on this connect; they only skip the same two reads. */
export type MurcottdActivationIdlePreRead = { transactionAbsent: boolean; fenceOpen: boolean }

export async function recoverInterruptedMurcottdActivation(
  options: MurcottdActivationRecoveryOptions,
  preRead?: MurcottdActivationIdlePreRead
): Promise<MurcottdActivationRecoveryResult> {
  const result = await recoverOnce(options, preRead)
  // Only a finished recovery is a settled start. 'none' precedes every launch, so ending the streak
  // there would keep a refusal that never clears looking self-clearing forever; pending and other
  // unverifiable answers leave the host as fenced as before. A ready launch ends it on its own.
  if (result.outcome === 'recovered') {
    endMurcottdLaunchBlockStreak(launchBlockStreakKey(options))
  }
  return result
}

/** The same streak the relaunch's own refusals count on (launchMurcottdAndAwaitReadiness). */
function launchBlockStreakKey(options: MurcottdActivationRecoveryOptions): string {
  return murcottdLaunchBlockStreakKey(
    options.conn,
    murcottdActivationTransactionRoot(options.host, options.remoteHome)
  )
}

async function recoverOnce(
  options: MurcottdActivationRecoveryOptions,
  preRead?: MurcottdActivationIdlePreRead
): Promise<MurcottdActivationRecoveryResult> {
  if (preRead?.transactionAbsent && preRead.fenceOpen) {
    return { outcome: 'none' }
  }
  try {
    if (
      !(await readMurcottdActivationTransaction(options)) &&
      !(await murcottdActivationFenceExists(options))
    ) {
      return { outcome: 'none' }
    }
    return await withStaleMurcottdActivationRecoveryLock(options, async (lock) => {
      const transaction = await readMurcottdActivationTransaction(options)
      if (!transaction) {
        // Interrupted release can remove the journal before the fence; finishing release is enough.
        return { outcome: 'none' }
      }
      const result = await reconcileMurcottdTransaction(options, transaction)
      if (result.outcome !== 'recovered') {
        lock.retain()
      } else {
        clearMurcottdActivationFailure(options)
      }
      return result
    })
  } catch (error) {
    if (error instanceof RemoteInstallLockBusyError) {
      // The fence may be the one this desktop's failed run left: its cause is the real error.
      const lastFailure = lastMurcottdActivationFailure(options)
      const failed = lastFailure
        ? `The last activation from this desktop failed: ${lastFailure} `
        : ''
      return {
        outcome: 'pending',
        code: 'murcottd_recovery_transaction_still_fresh',
        reason: `The activation fence is held by a run that may still be working. ${failed}Retry after the install lock recovery window.`
      }
    }
    const blocked = murcottdLaunchBlockedReason(error)
    if (blocked !== null) {
      // Retried unverifiable work would hit the same refusal on every connect; surface a lasting one,
      // and a self-clearing one once it repeats, so no caller retries it silently without end.
      // The relaunch already counted its refusal; a raw one (no such path today) counts here.
      const retry =
        error instanceof MurcottdLaunchBlockedError
          ? error.retry
          : retryMurcottdLaunchBlock(launchBlockStreakKey(options), blocked, options.host.os)
      const launchBlocked = new MurcottdLaunchBlockedError(blocked, retry, {
        cause: error,
        context: 'recovery',
        os: options.host.os
      })
      return {
        outcome: 'refused',
        verdict: 'unverifiable',
        code: retry ? MURCOTTD_RECOVERY_UNVERIFIABLE_CODE : MURCOTTD_RECOVERY_LAUNCH_BLOCKED_CODE,
        reason: launchBlocked.message,
        launchBlocked
      }
    }
    return {
      outcome: 'refused',
      verdict: 'unverifiable',
      code: MURCOTTD_RECOVERY_UNVERIFIABLE_CODE,
      reason:
        `The interrupted activation could not be reconciled safely: ${errorMessage(error)} ` +
        'The host remains fenced.',
      ...(isMurcottdLaunchFailure(error) ? { launchFailure: error } : {})
    }
  }
}

/** Requires a held fence; unverifiable steps throw to preserve it. */
async function reconcileMurcottdTransaction(
  options: MurcottdActivationRecoveryOptions,
  transaction: MurcottdActivationTransaction
): Promise<MurcottdActivationRecoveryResult> {
  // Whatever the journal decides next, the child of the lost supervisor must not keep the profile.
  const candidateStop =
    transaction.operation === 'activate' && transaction.candidateProcess
      ? await options.stopForegroundCandidate?.(transaction.candidateProcess)
      : undefined
  const plan = planMurcottdTransactionRecovery(
    transaction,
    await readMurcottdActivationRecord(options)
  )
  if (plan.action === 'refuse') {
    return { outcome: 'refused', verdict: 'unverifiable', code: plan.code, reason: plan.reason }
  }
  if (plan.action === 'undo' && transaction.operation === 'rollback' && transaction.stopRequest) {
    const stop = await recoverFencedMurcottdStop(options, transaction.stopRequest)
    if (stop.state === 'unsettled') {
      return {
        outcome: 'refused',
        verdict: stop.verdict,
        code: 'murcottd_recovery_rollback_stop_unsettled',
        reason: stop.reason
      }
    }
    // Recovery resumes the incumbent without applying the older snapshot.
    if (options.skipIncumbentLaunch) {
      return {
        outcome: 'recovered',
        resolution: 'restored-incumbent',
        activeVersion: transaction.incumbentVersion,
        readiness: null
      }
    }
    return reconcileMurcottdDecommission(options, {
      action: 'keep-serving',
      version: transaction.incumbentVersion
    })
  }
  if (
    plan.action === 'confirm-decommissioned' ||
    plan.action === 'resume-stop' ||
    plan.action === 'keep-serving'
  ) {
    return reconcileMurcottdDecommission(options, plan)
  }
  if (plan.action === 'stabilize-committed' || plan.action === 'finish-commit') {
    const activeVersion = plan.action === 'finish-commit' ? plan.record.active : plan.activeVersion
    if (!activeVersion) {
      throw new Error('The committed activation record has no active version.')
    }
    if (candidateStop && candidateStop !== 'exited') {
      // The undo path proves ownership when it quiesces; a committed slot must not be started on less.
      const owner = await dataRootOwnerAdmission(options, murcottdSlotDir(options, activeVersion))
      if (owner.decision !== 'proceed') {
        return {
          outcome: 'refused',
          verdict: 'unverifiable',
          code: owner.code,
          reason:
            `The committed server ${activeVersion} was not started: its journaled process could ` +
            `not be confirmed stopped (${candidateStop}) and the profile still has an owner. ${owner.reason}`
        }
      }
    }
    if (plan.action === 'finish-commit') {
      await writeMurcottdActivationRecord(options, plan.record)
    }
    return {
      outcome: 'recovered',
      resolution: 'committed',
      activeVersion,
      readiness: options.skipIncumbentLaunch
        ? null
        : await ensureMurcottdSlotServing(
            options,
            await resolveMurcottdSlotIdentity(options, activeVersion)
          )
    }
  }
  let launchFailure: Error | undefined
  if (
    !options.skipIncumbentLaunch &&
    transaction.operation === 'activate' &&
    plan.launchedVersion
  ) {
    const readiness = await resumeInterruptedMurcottdCandidate(options, transaction)
    if (readiness && 'outcome' in readiness) {
      return readiness
    }
    if (readiness && 'launchFailure' in readiness) {
      launchFailure = readiness.launchFailure
    } else if (readiness) {
      return {
        outcome: 'recovered',
        resolution: 'committed',
        activeVersion: transaction.candidateVersion,
        readiness
      }
    }
  }
  const fallbackIncumbent = await options.fallbackIncumbent?.(transaction.recordBefore)
  const recovery = await recoverMurcottdIncumbent(options, {
    transactionStartedAt: transaction.startedAt,
    launchedVersion: plan.launchedVersion,
    incumbent:
      fallbackIncumbent ??
      (plan.activeVersion ? await resolveMurcottdSlotIdentity(options, plan.activeVersion) : null),
    restoreState: plan.restoreState,
    launchedFromState: plan.launchedFromState,
    candidateProcess:
      transaction.operation === 'activate' ? transaction.candidateProcess : undefined
  })
  return recovery.outcome === 'refused'
    ? { ...recovery, ...(launchFailure ? { launchFailure } : {}) }
    : {
        outcome: 'recovered',
        resolution: 'restored-incumbent',
        activeVersion: fallbackIncumbent ? null : plan.activeVersion,
        readiness: recovery.readiness
      }
}
