/** Ends a cutover on one proven slot. */
import type { MurcottdPendingActivationIntent } from '../../../../shared/remote-runtime/serve-supervisor/murcottd-supervised-update-handoff'
import type { MurcottdActivationLockControl } from '../../../../main/managed-server/activation/murcottd-activation-lock'
import type {
  MurcottdActivationRecord,
  MurcottdBaseIdentity,
  MurcottdStateSnapshot
} from '../../../../main/managed-server/activation/murcottd-activation-record'
import type { MurcottdActivateTransaction } from '../../../../main/managed-server/activation/murcottd-activation-transaction'
import type {
  MurcottdSlotIdentity,
  MurcottdSlotOptions
} from '../../../../main/managed-server/activation/murcottd-recovery-slot'
import {
  putTransactionIncumbentBack,
  readRemoteMurcottdBuildHash,
  resolveMurcottdSlotIdentity,
  withActivatedVersion,
  withMurcottdActivationCandidateReady,
  writeMurcottdActivationRecord,
  writeMurcottdActivationTransaction
} from '../../../../main/managed-server/murcottd-serve-update-runtime'
import { baseOutranksActiveSlot } from './serve-murcottd-slot-selection'
import { readSupervisedMurcottdBase } from './serve-murcottd-supervised-base'
import { supervisedMurcottdRecoveryOptions } from './serve-murcottd-recovery-options'
import {
  clearMurcottdUpdateFailureNotice,
  writeMurcottdUpdateFailureNotice
} from './serve-murcottd-pending-intent'

/** Identifies the build to return to on rollback, matching boot selection when a newer base build outranks the record. */
export async function resolveCutoverIncumbent(options: {
  appRoot: string
  userDataPath: string
  fromVersion: string
  recordBefore: MurcottdActivationRecord
  slotOpts: MurcottdSlotOptions
}): Promise<{
  incumbent: MurcottdSlotIdentity
  previousBase?: MurcottdBaseIdentity
  effectiveRecordBefore: MurcottdActivationRecord
}> {
  const { recordBefore, slotOpts } = options
  const base = await readSupervisedMurcottdBase(options.appRoot, options.userDataPath)
  const incumbentIsBase = !recordBefore.active || baseOutranksActiveSlot(base, recordBefore)
  const recorded = incumbentIsBase ? base?.appVersion : recordBefore.activeAppVersion
  if (recorded !== options.fromVersion) {
    throw new Error(
      `server ${options.fromVersion} asked for the update, but the profile records ${recorded ?? 'no build'}.`
    )
  }
  if (!incumbentIsBase && recordBefore.active) {
    return {
      incumbent: await resolveMurcottdSlotIdentity(slotOpts, recordBefore.active),
      effectiveRecordBefore: recordBefore
    }
  }
  if (!base) {
    throw new Error('the base build is missing.')
  }
  const { murcottdVersion, dir: remoteDir } = await base.build()
  const buildHash = await readRemoteMurcottdBuildHash(slotOpts, remoteDir)
  return {
    incumbent: { version: murcottdVersion, remoteDir, buildHash },
    previousBase: { murcottdVersion, buildHash },
    effectiveRecordBefore: { ...recordBefore, active: null, activeAppVersion: undefined }
  }
}

/** Journal first, then the record: a crash between the two is finished by recovery, never undone. */
export async function commitActivatedMurcottdSlot(options: {
  slotOpts: MurcottdSlotOptions
  userDataPath: string
  intent: MurcottdPendingActivationIntent
  recordBefore: MurcottdActivationRecord
  snapshot: MurcottdStateSnapshot | null
  transaction: MurcottdActivateTransaction
  /** The base build a first cutover replaces; boot rollback returns to it only against this identity. */
  previousBase: MurcottdBaseIdentity | undefined
}): Promise<void> {
  const now = new Date()
  const recordAfter = withActivatedVersion(
    options.recordBefore,
    options.intent.candidateVersion,
    options.snapshot,
    now,
    options.intent.candidateAppVersion,
    options.previousBase
  )
  await writeMurcottdActivationTransaction(
    options.slotOpts,
    withMurcottdActivationCandidateReady(options.transaction, recordAfter, now)
  )
  await writeMurcottdActivationRecord(options.slotOpts, recordAfter)
  // A notice from an earlier attempt at this version would contradict the commit.
  await clearMurcottdUpdateFailureNotice(options.userDataPath).catch(() => undefined)
}

/**
 * The candidate never committed, so the snapshot is put back over anything it wrote, under the
 * profile's exclusive admission. If another owner is live or the restore cannot be done, fence,
 * journal and snapshot stay and nothing is started.
 */
export async function settleUnactivatedMurcottdCandidate(options: {
  slotOpts: MurcottdSlotOptions
  userDataPath: string
  intent: MurcottdPendingActivationIntent
  transaction: MurcottdActivateTransaction
  incumbent: MurcottdSlotIdentity
  /** False while the candidate was never spawned, so there is no state to compare. */
  launched: boolean
  lock: MurcottdActivationLockControl
  why: string
}): Promise<{ restored: true } | { restored: false; reason: string }> {
  const { intent, transaction } = options
  const failure = await putTransactionIncumbentBack(
    supervisedMurcottdRecoveryOptions({ ...options.slotOpts, userDataPath: options.userDataPath }),
    options.lock,
    {
      transactionStartedAt: transaction.startedAt,
      launchedVersion: options.launched ? intent.candidateVersion : null,
      incumbent: options.incumbent,
      restoreState: options.launched ? transaction.snapshot : null,
      candidateProcess: transaction.candidateProcess
    },
    // This run saw only its own child exit; whether anything else owns the profile is probed afresh.
    false
  )
  const reason = failure
    ? `Update to ${intent.candidateAppVersion} failed (${options.why}) and candidate slot ` +
      `${intent.candidateVersion} is stopped, but the previous build was not restored: ${failure} ` +
      `The activation fence, journal and snapshot ${transaction.snapshot.dirName} are retained.`
    : `Update to ${intent.candidateAppVersion} failed and was rolled back to ${intent.fromVersion}: ${options.why}`
  await writeMurcottdUpdateFailureNotice(options.userDataPath, intent.candidateAppVersion, reason)
  return failure ? { restored: false, reason } : { restored: true }
}
