// Exclusive hard links arbitrate stop versus cancel; cancel cannot succeed once dispatch wins.
import { linkSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import {
  MurcottdManagedStopDecisionSchema,
  MurcottdManagedStopRequestSchema,
  type MurcottdManagedStopDecision,
  type MurcottdManagedStopRequest
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import { murcottdStopReceiptPath, readMurcottdStopReceipt } from './murcottd-completed-stop-receipt'
import { hasErrorCode } from '../../../daemon/endpoint/identity/daemon-process-inspection'

type MurcottdManagedStopDecisionValue = MurcottdManagedStopDecision['decision']

export function readMurcottdManagedStopDecision(
  request: MurcottdManagedStopRequest
): MurcottdManagedStopDecisionValue | null {
  return (
    readMurcottdStopReceipt(request, 'decision', MurcottdManagedStopDecisionSchema)?.decision ??
    null
  )
}

export function claimMurcottdManagedStopDecision(
  input: MurcottdManagedStopRequest,
  decision: MurcottdManagedStopDecisionValue
): MurcottdManagedStopDecisionValue
export function claimMurcottdManagedStopDecision(
  input: MurcottdManagedStopRequest,
  decision: MurcottdManagedStopDecisionValue,
  mayClaim: () => boolean
): MurcottdManagedStopDecisionValue | null
export function claimMurcottdManagedStopDecision(
  input: MurcottdManagedStopRequest,
  decision: MurcottdManagedStopDecisionValue,
  mayClaim?: () => boolean
): MurcottdManagedStopDecisionValue | null {
  const request = MurcottdManagedStopRequestSchema.parse(input)
  const path = murcottdStopReceiptPath(request, 'decision')
  const staged = `${path}.${process.pid}.${randomUUID()}.staged`
  const record: MurcottdManagedStopDecision = {
    schemaVersion: 1,
    kind: 'murcottd_managed_stop_decision',
    request,
    decision
  }
  if (!writeDurableSecureJsonFile(staged, record)) {
    rmSync(staged, { force: true })
    throw new Error('murcottd_managed_stop_decision_permissions_unconfirmed')
  }
  try {
    const canClaim = mayClaim?.() ?? true
    if (canClaim) {
      try {
        linkSync(staged, path)
        return decision
      } catch (error) {
        if (!hasErrorCode(error, 'EEXIST')) {
          throw error
        }
      }
    }
    // Expiration prevents a new claim. A committed decision still owns the stop.
    const standing = readMurcottdManagedStopDecision(request)
    if (!standing && canClaim) {
      throw new Error('murcottd_managed_stop_decision_unverifiable')
    }
    return standing
  } finally {
    try {
      rmSync(staged, { force: true })
    } catch (error) {
      console.warn('[murcottd] could not remove staged managed-stop decision:', error)
    }
  }
}
