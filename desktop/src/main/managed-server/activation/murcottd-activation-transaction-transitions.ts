import type { MurcottdActivationRecord } from './murcottd-activation-record'
import { MURCOTTD_ACTIVATION_TRANSACTION_SCHEMA_VERSION } from './murcottd-activation-transaction-schema'
import type { MurcottdCandidateProcess } from './murcottd-foreground-candidate-process'
import type {
  MurcottdActivateTransaction,
  MurcottdRollbackTransaction
} from './murcottd-activation-transaction'

export function createMurcottdActivationTransaction(options: {
  transactionId: string
  candidateVersion: string
  appVersion?: string
  recordBefore: MurcottdActivationRecord
  snapshotDirName: string
  now: Date
}): MurcottdActivateTransaction {
  const timestamp = options.now.toISOString()
  return {
    schemaVersion: MURCOTTD_ACTIVATION_TRANSACTION_SCHEMA_VERSION,
    transactionId: options.transactionId,
    operation: 'activate',
    phase: 'prepared',
    startedAt: timestamp,
    updatedAt: timestamp,
    candidateVersion: options.candidateVersion,
    candidateAppVersion: options.appVersion ?? null,
    recordBefore: options.recordBefore,
    recordAfter: null,
    snapshot: { dirName: options.snapshotDirName, state: 'pending' }
  }
}

export function withMurcottdActivationIncumbentStopped(
  transaction: MurcottdActivateTransaction,
  now: Date
): MurcottdActivateTransaction {
  return {
    ...transaction,
    phase: 'incumbent-stopped',
    updatedAt: now.toISOString()
  }
}

export function withMurcottdActivationSnapshot(
  transaction: MurcottdActivateTransaction,
  state: 'captured' | 'empty',
  now: Date
): MurcottdActivateTransaction {
  return {
    ...transaction,
    phase: 'snapshot-captured',
    updatedAt: now.toISOString(),
    snapshot: { dirName: transaction.snapshot.dirName, state }
  }
}

export function withMurcottdActivationCandidateProcess(
  transaction: MurcottdActivateTransaction,
  candidateProcess: MurcottdCandidateProcess,
  now: Date
): MurcottdActivateTransaction {
  return { ...transaction, updatedAt: now.toISOString(), candidateProcess }
}

export function withMurcottdActivationCandidateReady(
  transaction: MurcottdActivateTransaction,
  recordAfter: MurcottdActivationRecord,
  now: Date
): MurcottdActivateTransaction {
  return {
    ...transaction,
    phase: 'candidate-ready',
    updatedAt: now.toISOString(),
    recordAfter
  }
}

export function createMurcottdRollbackTransaction(options: {
  transactionId: string
  incumbentVersion: string
  targetVersion: string
  recordBefore: MurcottdActivationRecord
  recordAfter: MurcottdActivationRecord
  rescueDirName: string
  now: Date
}): MurcottdRollbackTransaction {
  const timestamp = options.now.toISOString()
  return {
    schemaVersion: MURCOTTD_ACTIVATION_TRANSACTION_SCHEMA_VERSION,
    transactionId: options.transactionId,
    operation: 'rollback',
    phase: 'prepared',
    startedAt: timestamp,
    updatedAt: timestamp,
    incumbentVersion: options.incumbentVersion,
    targetVersion: options.targetVersion,
    recordBefore: options.recordBefore,
    recordAfter: options.recordAfter,
    rescue: { dirName: options.rescueDirName, state: 'pending' }
  }
}

export function withMurcottdRollbackPhase(
  { stopRequest: _stopRequest, ...transaction }: MurcottdRollbackTransaction,
  phase: 'incumbent-stopped' | 'rollback-state-restored' | 'target-ready',
  now: Date
): MurcottdRollbackTransaction {
  return { ...transaction, phase, updatedAt: now.toISOString() }
}

export function withMurcottdRollbackRescue(
  transaction: MurcottdRollbackTransaction,
  state: 'captured' | 'empty',
  now: Date
): MurcottdRollbackTransaction {
  return {
    ...transaction,
    phase: 'rescue-captured',
    updatedAt: now.toISOString(),
    rescue: { dirName: transaction.rescue.dirName, state }
  }
}
