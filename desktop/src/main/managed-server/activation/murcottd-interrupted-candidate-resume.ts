/** Resume through the original readiness gate before undoing: the candidate may already serve changed state, and stopping it could require operator consent before anything can serve again. */
import type { ServeReadiness } from '../../server/serve-readiness'
import { withActivatedVersion } from './murcottd-activation-record'
import { writeMurcottdActivationRecord } from './murcottd-activation-record-store'
import type { MurcottdActivateTransaction } from './murcottd-activation-transaction'
import { writeMurcottdActivationTransaction } from './murcottd-activation-transaction-store'
import { withMurcottdActivationCandidateReady } from './murcottd-activation-transaction-transitions'
import { MurcottdActiveReadinessError } from './murcottd-active-readiness'
import { murcottdLivenessProvenExited } from '../install/murcottd-remote-launch'
import {
  MURCOTTD_RECOVERY_CHANGED_STATE_CODE,
  type MurcottdManagedRefusal
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import {
  ensureMurcottdSlotServing,
  murcottdSlotDir,
  resolveMurcottdSlotIdentity,
  slotLiveness
} from './murcottd-recovery-slot'
import type { MurcottdIncumbentRecoveryOptions } from './murcottd-incumbent-recovery'
import { isMurcottdLaunchFailure } from './murcottd-launch-failure'

/** Under the held fence, return null (or the candidate's launch failure) for undo; a refusal leaves the host untouched for an operator. */
export async function resumeInterruptedMurcottdCandidate(
  options: MurcottdIncumbentRecoveryOptions,
  transaction: MurcottdActivateTransaction
): Promise<ServeReadiness | MurcottdManagedRefusal | { launchFailure: Error } | null> {
  const snapshotState = transaction.snapshot.state
  const incumbent = transaction.recordBefore.active
  if (
    transaction.phase !== 'snapshot-captured' ||
    snapshotState === 'pending' ||
    // A serving incumbent holds the port and instance lock; undo keeps it.
    (incumbent !== null &&
      !murcottdLivenessProvenExited(
        await slotLiveness(options, murcottdSlotDir(options, incumbent))
      ))
  ) {
    return null
  }
  const candidate = await resolveMurcottdSlotIdentity(options, transaction.candidateVersion)
  const candidateLiveness = await slotLiveness(options, candidate.remoteDir)
  // Old journals lack candidate app version, so commit would drop downgrade protection; undo a possibly serving candidate only with consent.
  if (transaction.candidateAppVersion === undefined) {
    if (murcottdLivenessProvenExited(candidateLiveness) || options.acceptChangedState) {
      return null
    }
    if (candidateLiveness === 'UNKNOWN') {
      throw new Error(`Could not tell whether murcottd ${transaction.candidateVersion} is running.`)
    }
    return {
      outcome: 'refused',
      verdict: 'live',
      code: MURCOTTD_RECOVERY_CHANGED_STATE_CODE,
      reason:
        `An older Murcott left version ${transaction.candidateVersion} running without finishing ` +
        'its update, and did not record which app started it, so it was neither committed nor ' +
        'stopped. Recover to stop it, restore the prelaunch snapshot and restart the previous ' +
        'build; what it changed is discarded.'
    }
  }
  // Undo must rule out an unprovable candidate before starting another slot.
  if (candidateLiveness === 'UNKNOWN') {
    return null
  }
  let readiness: ServeReadiness
  try {
    readiness = await ensureMurcottdSlotServing(options, candidate)
  } catch (error) {
    // Only candidate evidence permits undo; unanswered hosts retain the fence.
    if (error instanceof MurcottdActiveReadinessError && error.verdict !== 'unverifiable') {
      // Undo still follows; the failed candidate launch is a failed run all the same.
      return isMurcottdLaunchFailure(error) ? { launchFailure: error } : null
    }
    throw error
  }
  const now = new Date()
  const recordAfter = withActivatedVersion(
    transaction.recordBefore,
    transaction.candidateVersion,
    snapshotState === 'captured'
      ? {
          dirName: transaction.snapshot.dirName,
          takenBeforeVersion: transaction.candidateVersion,
          readableByVersion: incumbent,
          takenAt: transaction.startedAt
        }
      : null,
    now,
    transaction.candidateAppVersion ?? undefined
  )
  await writeMurcottdActivationTransaction(
    options,
    withMurcottdActivationCandidateReady(transaction, recordAfter, now)
  )
  await writeMurcottdActivationRecord(options, recordAfter)
  return readiness
}
