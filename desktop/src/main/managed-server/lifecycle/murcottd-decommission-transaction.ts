// Only process-exited may commit; dispatched phases nest under prepared for released readers.
import {
  serializeMurcottdActivationRecord,
  withDeactivatedVersion,
  withDeactivatedVersionCommitted,
  type MurcottdActivationRecord
} from '../activation/murcottd-activation-record'
import { MURCOTTD_ACTIVATION_TRANSACTION_SCHEMA_VERSION } from '../activation/murcottd-activation-transaction-schema'
import type { MurcottdManagedStopRequest } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'

export type MurcottdDecommissionTransaction = {
  schemaVersion: typeof MURCOTTD_ACTIVATION_TRANSACTION_SCHEMA_VERSION
  transactionId: string
  operation: 'decommission'
  phase: 'prepared' | 'stop-dispatched' | 'process-exited'
  startedAt: string
  updatedAt: string
  activeVersion: string
  recordBefore: MurcottdActivationRecord
  recordAfter: MurcottdActivationRecord
  request: MurcottdManagedStopRequest | null
}

/** Released desktops drop this field. */
type MurcottdDecommissionDispatch = {
  phase: 'stop-dispatched' | 'process-exited'
  request: MurcottdManagedStopRequest
}

type MurcottdDecommissionJournal = Omit<MurcottdDecommissionTransaction, 'phase' | 'request'> & {
  phase: 'prepared'
  request: null
  dispatched?: MurcottdDecommissionDispatch
}

export type MurcottdDecommissionRecoveryPlan =
  | { action: 'confirm-decommissioned'; version: string; record: MurcottdActivationRecord | null }
  /** Completion or cancellation must settle a possibly delivered request. */
  | { action: 'resume-stop'; request: MurcottdManagedStopRequest; record: MurcottdActivationRecord }
  | { action: 'keep-serving'; version: string }

export function createMurcottdDecommissionTransaction(options: {
  transactionId: string
  recordBefore: MurcottdActivationRecord & { active: string }
  now: Date
}): MurcottdDecommissionTransaction {
  const timestamp = options.now.toISOString()
  return {
    schemaVersion: MURCOTTD_ACTIVATION_TRANSACTION_SCHEMA_VERSION,
    transactionId: options.transactionId,
    operation: 'decommission',
    phase: 'prepared',
    startedAt: timestamp,
    updatedAt: timestamp,
    activeVersion: options.recordBefore.active,
    recordBefore: options.recordBefore,
    recordAfter: withDeactivatedVersion(options.recordBefore),
    request: null
  }
}

export function withMurcottdDecommissionStopDispatched(
  transaction: MurcottdDecommissionTransaction,
  request: MurcottdManagedStopRequest,
  now: Date
): MurcottdDecommissionTransaction {
  return { ...transaction, phase: 'stop-dispatched', updatedAt: now.toISOString(), request }
}

export function withMurcottdDecommissionProcessExited(
  transaction: MurcottdDecommissionTransaction,
  now: Date
): MurcottdDecommissionTransaction {
  return { ...transaction, phase: 'process-exited', updatedAt: now.toISOString() }
}

/** Keep top-level prepared so released readers relaunch the recorded build instead of downgrading.
 * Their parser drops dispatched; their completed-stop path loses activeAppVersion protection. */
export function murcottdDecommissionJournal(
  transaction: MurcottdDecommissionTransaction
): MurcottdDecommissionJournal {
  const { phase, request, ...rest } = transaction
  return phase === 'prepared' || !request
    ? { ...rest, phase: 'prepared', request: null }
    : { ...rest, phase: 'prepared', request: null, dispatched: { phase, request } }
}

export function murcottdDecommissionTransactionDefect(
  transaction: MurcottdDecommissionTransaction
): string | null {
  if (transaction.recordBefore.active !== transaction.activeVersion) {
    return 'decommission version does not match recordBefore'
  }
  if (
    serializeMurcottdActivationRecord(transaction.recordAfter) !==
    serializeMurcottdActivationRecord(withDeactivatedVersion(transaction.recordBefore))
  ) {
    return 'recordAfter is not the deactivated recordBefore'
  }
  if (transaction.request && transaction.request.version !== transaction.activeVersion) {
    return 'stop request names another version'
  }
  return null
}

export function planMurcottdDecommissionRecovery(
  transaction: MurcottdDecommissionTransaction,
  committed: boolean
): MurcottdDecommissionRecoveryPlan {
  if (committed) {
    return { action: 'confirm-decommissioned', version: transaction.activeVersion, record: null }
  }
  if (transaction.phase === 'process-exited') {
    return {
      action: 'confirm-decommissioned',
      version: transaction.activeVersion,
      record: committedMurcottdDecommissionRecord(transaction)
    }
  }
  if (transaction.phase === 'stop-dispatched' && transaction.request) {
    return {
      action: 'resume-stop',
      request: transaction.request,
      record: committedMurcottdDecommissionRecord(transaction)
    }
  }
  return { action: 'keep-serving', version: transaction.activeVersion }
}

/** Preserve advisory fields alongside the journaled recordAfter. */
export function committedMurcottdDecommissionRecord(
  transaction: MurcottdDecommissionTransaction
): MurcottdActivationRecord {
  return withDeactivatedVersionCommitted(transaction.recordBefore)
}
