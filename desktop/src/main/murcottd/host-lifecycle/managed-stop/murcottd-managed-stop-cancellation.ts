import { rmSync } from 'node:fs'
import type {
  MurcottdManagedStopCancellation,
  MurcottdManagedStopRequest
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import { claimMurcottdManagedStopDecision } from './murcottd-managed-stop-decision'
import {
  murcottdManagedStopRequestPath,
  readMurcottdManagedStopRequest
} from './murcottd-managed-stop-request'

/** Dispatched stops cannot be canceled; their completion verdict remains authoritative. */
export function cancelMurcottdManagedStop(
  request: MurcottdManagedStopRequest,
  standingCancellation: 'canceled' | null = null
): MurcottdManagedStopCancellation['outcome'] {
  const outcome = standingCancellation ?? claimMurcottdManagedStopDecision(request, 'canceled')
  if (outcome === 'canceled') {
    withdrawMurcottdManagedStopRequest(request)
  }
  return outcome
}

export function withdrawMurcottdManagedStopRequest(request: MurcottdManagedStopRequest): void {
  const path = murcottdManagedStopRequestPath(request.instance)
  try {
    if (readMurcottdManagedStopRequest(path).transactionId === request.transactionId) {
      rmSync(path, { force: true })
    }
  } catch {
    // The persisted decision fences this transaction even if its request is gone.
  }
}
