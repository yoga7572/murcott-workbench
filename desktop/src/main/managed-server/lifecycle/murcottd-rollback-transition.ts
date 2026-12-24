import { murcottdRemoteBaseDir } from '../install/murcottd-remote-windows-node'
import { randomUUID } from 'node:crypto'
import type {
  MurcottdRollbackOptions,
  MurcottdRollbackResult
} from '../install/murcottd-remote-rollback'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { withRolledBackVersion } from '../activation/murcottd-activation-record'
import { writeMurcottdActivationRecord } from '../activation/murcottd-activation-record-store'
import { launchAndJudgeMurcottdSlot } from '../activation/murcottd-candidate-launch-verdict'
import { assessMurcottdRollback } from './murcottd-rollback-safety'
import { MURCOTTD_LOG_FILENAME } from '../install/murcottd-remote-host-support'
import {
  captureMurcottdStateSnapshotCommand,
  murcottdRollbackRescueDirName,
  parseMurcottdSnapshotCapture,
  parseMurcottdSnapshotPresence,
  parseMurcottdSnapshotRestore,
  probeMurcottdStateSnapshotCommand,
  restoreMurcottdStateSnapshotCommand
} from '../host-state/murcottd-state-snapshot'
import {
  newestStateMtimeCommand,
  parseNewestStateMtimeSeconds
} from '../host-state/murcottd-state-newest-mtime'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import type { MurcottdActivationLockControl } from '../activation/murcottd-activation-lock'
import {
  rollbackStartingState,
  type MurcottdRollbackTransaction
} from '../activation/murcottd-activation-transaction'
import {
  createMurcottdRollbackTransaction,
  withMurcottdRollbackPhase,
  withMurcottdRollbackRescue
} from '../activation/murcottd-activation-transaction-transitions'
import { writeMurcottdActivationTransaction } from '../activation/murcottd-activation-transaction-store'
import {
  ROLLBACK_STALE_COUNT,
  rollbackLiveChatRefusal,
  rollbackRecountRefusal
} from './murcottd-rollback-admission'
import { createMurcottdManagedStopRequest } from './murcottd-managed-remote-stop'
import { runFencedStop } from '../activation/murcottd-fenced-stop'
import {
  execMurcottdRemoteOr,
  withoutAbortSignal
} from '../install/murcottd-remote-runtime-control'
import { execMurcottdStateMutationOr } from '../host-state/murcottd-state-mutation-exec'
import {
  murcottdSlotDir,
  resolveMurcottdSlotIdentity,
  type MurcottdSlotIdentity
} from '../activation/murcottd-recovery-slot'
import { murcottdSnapshotPath } from '../activation/murcottd-incumbent-recovery'
import {
  putTransactionIncumbentBack,
  restoreAfterRejectedCandidate
} from '../activation/murcottd-transaction-incumbent'
import {
  readMurcottdRollbackBarrierTarget,
  rollbackBarrierRefusal,
  stopIncumbentBehindTerminalBarrier
} from './murcottd-rollback-terminal-barrier'
import { withMurcottdLogTail } from '../install/murcottd-remote-log-tail'
import { errorMessage } from '../../../shared/errors/error-message'

async function stateWritesSinceActivation(
  options: MurcottdRollbackOptions
): Promise<boolean | null> {
  const activatedAtSeconds = Math.floor(Date.parse(options.record.activatedAt ?? '') / 1000)
  if (!Number.isFinite(activatedAtSeconds)) {
    return null
  }
  const newest = parseNewestStateMtimeSeconds(
    await execMurcottdRemoteOr(
      options,
      newestStateMtimeCommand(
        options.host,
        options.userDataDir,
        murcottdRemoteBaseDir(options.host, options.remoteHome)
      )
    )
  )
  return newest === null ? null : newest >= activatedAtSeconds
}

export async function rollbackMurcottdLocked(
  options: MurcottdRollbackOptions,
  lock: MurcottdActivationLockControl
): Promise<MurcottdRollbackResult> {
  const liveChats = rollbackLiveChatRefusal(options.census)
  if (liveChats) {
    return liveChats
  }
  const now = options.now ?? ((): Date => new Date())
  const snapshot = options.record.snapshot
  const presence = snapshot
    ? parseMurcottdSnapshotPresence(
        await execMurcottdRemoteOr(
          options,
          probeMurcottdStateSnapshotCommand(
            options.host,
            murcottdSnapshotPath(options, snapshot.dirName),
            murcottdRemoteBaseDir(options.host, options.remoteHome)
          )
        )
      )
    : 'absent'
  const safety = assessMurcottdRollback({
    record: options.record,
    snapshotPresent: presence === 'unverifiable' ? null : presence === 'present',
    census: options.census,
    targetDaemonProtocol: options.targetDaemonProtocol,
    stateWritesSinceActivation: await stateWritesSinceActivation(options)
  })
  if (safety.safety === 'unsafe') {
    return { outcome: 'refused', code: safety.code, reason: safety.reason }
  }
  if (!snapshot || !options.record.active) {
    return {
      outcome: 'refused',
      code: 'murcottd_rollback_no_active',
      reason: 'No murcottd version is active on this host, so there is nothing to roll back from.'
    }
  }
  let incumbent: MurcottdSlotIdentity
  try {
    incumbent = await resolveMurcottdSlotIdentity(options, options.record.active)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return {
      outcome: 'refused',
      code: 'murcottd_rollback_active_identity_unverifiable',
      reason: `The active murcottd identity could not be verified: ${errorMessage(error)} Nothing was changed.`
    }
  }

  const barrierTarget = await readMurcottdRollbackBarrierTarget(options, incumbent.version)
  if (barrierTarget.state === 'refused') {
    return { outcome: 'refused', code: barrierTarget.code, reason: barrierTarget.reason }
  }
  const startedAt = now()
  let transaction: MurcottdRollbackTransaction = createMurcottdRollbackTransaction({
    transactionId: randomUUID(),
    incumbentVersion: incumbent.version,
    targetVersion: safety.target,
    recordBefore: options.record,
    recordAfter: withRolledBackVersion(options.record, startedAt),
    rescueDirName: murcottdRollbackRescueDirName(incumbent.version, startedAt.getTime()),
    now: startedAt
  })
  const fenced = await runFencedStop({
    admissionFenceId: barrierTarget.fencedManagedStop ? transaction.transactionId : undefined,
    recountCensus: options.recountCensus,
    releaseIncumbentAdmission: options.releaseIncumbentAdmission,
    now: () => now().getTime(),
    refuse: (census) => rollbackRecountRefusal(census, barrierTarget.fencedManagedStop),
    prepare: (deadline) => {
      if (deadline !== undefined) {
        lock.retainOnError()
        transaction = {
          ...transaction,
          stopRequest: createMurcottdManagedStopRequest(
            barrierTarget.context,
            transaction.transactionId,
            deadline
          )
        }
      }
      return writeMurcottdActivationTransaction(options, transaction)
    },
    stale: () => ROLLBACK_STALE_COUNT,
    stop: (stillFenced) => {
      lock.retainOnError()
      // Cancellation after mutation could strand a stopped host; finish or recover instead.
      options = withoutAbortSignal(options)
      // Pre-lock census can go stale; the fenced stop supplies the terminal-safety proof.
      return stopIncumbentBehindTerminalBarrier(
        options,
        transaction.stopRequest ??
          createMurcottdManagedStopRequest(barrierTarget.context, transaction.transactionId),
        stillFenced
      )
    },
    // Withdrawn stops leave the incumbent serving and needing admission reopened.
    stopMayHaveBeenSent: (barrier) => barrier.state !== 'withdrawn'
  })
  if ('refused' in fenced) {
    return fenced.refused
  }
  const blocked = rollbackBarrierRefusal(fenced.stopped)
  if (blocked) {
    if (blocked.retainFence) {
      lock.retain()
    }
    const recovered = blocked.restartIncumbent
      ? ` ${await putIncumbentBack(options, lock, transaction, incumbent)}`
      : ''
    return { outcome: blocked.outcome, code: blocked.code, reason: blocked.reason + recovered }
  }
  transaction = withMurcottdRollbackPhase(transaction, 'incumbent-stopped', now())
  await writeMurcottdActivationTransaction(options, transaction)

  const rescue = parseMurcottdSnapshotCapture(
    await execMurcottdStateMutationOr(
      options,
      captureMurcottdStateSnapshotCommand(
        options.host,
        options.userDataDir,
        murcottdSnapshotPath(options, transaction.rescue.dirName),
        murcottdRemoteBaseDir(options.host, options.remoteHome)
      )
    )
  )
  if (rescue === 'failed') {
    const recovered = await putIncumbentBack(options, lock, transaction, incumbent)
    return {
      outcome: 'failed',
      code: 'murcottd_rollback_rescue_snapshot_failed',
      reason:
        'The current state could not be preserved in a rescue snapshot, so the data root was ' +
        `not replaced. ${recovered}`
    }
  }
  transaction = withMurcottdRollbackRescue(transaction, rescue, now())
  await writeMurcottdActivationTransaction(options, transaction)

  // Restore before launching: older builds must never load newer state.
  const restored = parseMurcottdSnapshotRestore(
    await execMurcottdStateMutationOr(
      options,
      restoreMurcottdStateSnapshotCommand(
        options.host,
        options.userDataDir,
        murcottdSnapshotPath(options, snapshot.dirName),
        murcottdRemoteBaseDir(options.host, options.remoteHome)
      )
    )
  )
  if (restored !== 'restored') {
    const recovered = await putIncumbentBack(options, lock, transaction, incumbent)
    return {
      outcome: 'failed',
      code: 'murcottd_rollback_restore_failed',
      reason: `The pre-activation snapshot could not be restored (${restored}). ${recovered}`
    }
  }
  transaction = withMurcottdRollbackPhase(transaction, 'rollback-state-restored', now())
  await writeMurcottdActivationTransaction(options, transaction)

  const targetDir = murcottdSlotDir(options, safety.target)
  const { verdict, launchError, launchOwnership, launchSpawnedPid } =
    await launchAndJudgeMurcottdSlot(options, {
      remoteInstallDir: targetDir,
      fullVersion: safety.target,
      buildHash: options.targetBuildHash
    })
  if (verdict.decision === 'reject') {
    const reason =
      launchError === undefined
        ? verdict.reason
        : `It failed while starting: ${errorMessage(launchError)}`
    const recovered = await restoreAfterRejectedCandidate(options, lock, {
      launchedDir: targetDir,
      launchedVersion: safety.target,
      transactionStartedAt: transaction.startedAt,
      incumbent,
      restoreState: rescueVerdict(transaction),
      launchedFromState: rollbackStartingState(transaction),
      launchOwnership,
      launchSpawnedPid
    })
    return {
      outcome: 'failed',
      code: launchError === undefined ? verdict.code : 'murcottd_rollback_target_launch_failed',
      reason: await withMurcottdLogTail(
        options,
        targetDir,
        `The rollback target ${safety.target} did not come up healthy: ${reason} ${recovered} ` +
          `Its stderr is at ${joinRemotePath(options.host, targetDir, MURCOTTD_LOG_FILENAME)}.`
      )
    }
  }

  // Until target readiness is proven, active must still identify the recoverable incumbent.
  transaction = withMurcottdRollbackPhase(transaction, 'target-ready', now())
  await writeMurcottdActivationTransaction(options, transaction)
  await writeMurcottdActivationRecord(options, transaction.recordAfter)
  return {
    outcome: 'rolled-back',
    target: safety.target,
    discarded: safety.safety === 'lossy' ? safety.discards : [],
    verdict
  }
}

type RestoreState = Parameters<typeof putTransactionIncumbentBack>[2]['restoreState']

function rescueVerdict(transaction: MurcottdRollbackTransaction): RestoreState {
  return transaction.rescue.state === 'pending' ? null : transaction.rescue
}

async function putIncumbentBack(
  options: MurcottdRollbackOptions,
  lock: MurcottdActivationLockControl,
  transaction: MurcottdRollbackTransaction,
  incumbent: MurcottdSlotIdentity
): Promise<string> {
  const failure = await putTransactionIncumbentBack(options, lock, {
    transactionStartedAt: transaction.startedAt,
    launchedVersion: null,
    incumbent,
    restoreState: rescueVerdict(transaction)
  })
  return failure ?? `murcottd ${incumbent.version} was restored and is serving again.`
}
