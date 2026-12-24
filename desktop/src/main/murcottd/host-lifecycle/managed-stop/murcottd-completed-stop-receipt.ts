import { lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import { readNodeFileSyncWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import { hasErrorCode } from '../../../daemon/endpoint/identity/daemon-process-inspection'
import {
  MURCOTTD_STOP_RECEIPTS_DIRNAME,
  MurcottdCompletedStopReceiptSchema,
  MurcottdManagedStopRequestSchema,
  MurcottdDaemonRetirementRecordSchema,
  murcottdManagedStopRequestKey,
  type MurcottdCompletedStopReceipt,
  type MurcottdDaemonRetirementRecord,
  type MurcottdManagedStopRequest
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'

const RECEIPT_MAX_BYTES = 64 * 1024

type ReceiptKind = 'completed' | 'retirement' | 'decision'

export function murcottdStopReceiptPath(
  request: MurcottdManagedStopRequest,
  kind: ReceiptKind
): string {
  const { transactionId, instance } = MurcottdManagedStopRequestSchema.parse(request)
  const suffix = kind === 'completed' ? '' : `.${kind}`
  return join(
    dirname(instance.lockPath),
    MURCOTTD_STOP_RECEIPTS_DIRNAME,
    `${transactionId}${suffix}.json`
  )
}

/** Absent returns null; mismatched request receipts throw. */
export function readMurcottdStopReceipt<T extends { request: MurcottdManagedStopRequest }>(
  request: MurcottdManagedStopRequest,
  kind: ReceiptKind,
  schema: z.ZodType<T>
): T | null {
  const path = murcottdStopReceiptPath(request, kind)
  try {
    if (!lstatSync(path).isFile()) {
      throw new Error('murcottd_stop_receipt_unverifiable')
    }
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return null
    }
    throw error
  }
  const receipt = schema.parse(
    JSON.parse(readNodeFileSyncWithinLimit(path, RECEIPT_MAX_BYTES).buffer.toString('utf8'))
  )
  if (murcottdManagedStopRequestKey(receipt.request) !== murcottdManagedStopRequestKey(request)) {
    throw new Error('murcottd_stop_receipt_mismatch')
  }
  return receipt
}

function writeReceipt(
  request: MurcottdManagedStopRequest,
  kind: ReceiptKind,
  receipt: unknown
): void {
  if (!writeDurableSecureJsonFile(murcottdStopReceiptPath(request, kind), receipt)) {
    throw new Error('murcottd_stop_receipt_permissions_unconfirmed')
  }
}

export function readMurcottdCompletedStopReceipt(
  request: MurcottdManagedStopRequest
): MurcottdCompletedStopReceipt | null {
  return readMurcottdStopReceipt(request, 'completed', MurcottdCompletedStopReceiptSchema)
}

/** Persist only after proven exit and fsync even existing receipts.
 * Missing retirement records remain unverifiable. */
export function persistMurcottdCompletedStopReceipt(
  request: MurcottdManagedStopRequest,
  exitedAt: Date
): MurcottdCompletedStopReceipt {
  const parsed = MurcottdManagedStopRequestSchema.parse(request)
  const retirement = parsed.retireIdleDaemon
    ? (readMurcottdDaemonRetirementRecord(parsed)?.retirement ?? 'unverifiable')
    : undefined
  const receipt = readMurcottdCompletedStopReceipt(parsed) ?? {
    schemaVersion: 1 as const,
    kind: 'murcottd_managed_stop_completed' as const,
    request: parsed,
    exitedAt: exitedAt.toISOString(),
    ...(retirement ? { retirement } : {})
  }
  writeReceipt(parsed, 'completed', receipt)
  return receipt
}

export function readMurcottdDaemonRetirementRecord(
  request: MurcottdManagedStopRequest
): MurcottdDaemonRetirementRecord | null {
  return readMurcottdStopReceipt(request, 'retirement', MurcottdDaemonRetirementRecordSchema)
}

export function persistMurcottdDaemonRetirementRecord(
  request: MurcottdManagedStopRequest,
  outcome: Pick<MurcottdDaemonRetirementRecord, 'retirement' | 'liveSessions' | 'reason'>
): void {
  writeReceipt(request, 'retirement', {
    schemaVersion: 1,
    kind: 'murcottd_managed_stop_retirement',
    request: MurcottdManagedStopRequestSchema.parse(request),
    // Name fields explicitly; extra in-process fields would fail the strict schema.
    retirement: outcome.retirement,
    liveSessions: outcome.liveSessions,
    reason: outcome.reason
  })
}
