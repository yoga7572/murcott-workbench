// Lost stop answers are unverifiable; only confirmed exit or cancellation releases the fence.
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import {
  cancelRemoteMurcottdManagedStop,
  completeRemoteMurcottdManagedStop,
  MurcottdManagedStopDispatchExpiredError
} from './murcottd-managed-remote-stop'
import type { MurcottdSlotOptions } from '../activation/murcottd-recovery-slot'
import type {
  MurcottdDaemonRetirementVerdict,
  MurcottdManagedStopRequest
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import { errorMessage } from '../../../shared/errors/error-message'

type MurcottdDecommissionStopSettlement =
  | { state: 'exited'; retirement: MurcottdDaemonRetirementVerdict }
  /** Confirmed cancellation leaves the incumbent serving. */
  | { state: 'withdrawn'; verdict: 'live' | 'unverifiable'; reason: string }
  /** Stop underway or unconfirmed; retain the fence. */
  | { state: 'unsettled'; verdict: 'live' | 'unverifiable'; reason: string }

export async function settleMurcottdDecommissionStop(
  options: MurcottdSlotOptions,
  request: MurcottdManagedStopRequest,
  stillFenced?: () => boolean
): Promise<MurcottdDecommissionStopSettlement> {
  let verdict: 'live' | 'unverifiable'
  let reason: string
  try {
    const completion = await completeRemoteMurcottdManagedStop(options, request, stillFenced)
    if (completion.verdict === 'exited') {
      // A completion without a recorded outcome proves exit but not retirement.
      return { state: 'exited', retirement: completion.retirement ?? 'unverifiable' }
    }
    verdict = completion.verdict
    reason = `murcottd ${request.version} did not exit (${completion.verdict}).`
  } catch (error) {
    if (error instanceof MurcottdManagedStopDispatchExpiredError) {
      return { state: 'withdrawn', verdict: 'unverifiable', reason: error.message }
    }
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    verdict = 'unverifiable'
    reason = `The host gave no verifiable stop verdict: ${errorMessage(error)}`
  }
  try {
    const cancellation = await cancelRemoteMurcottdManagedStop(options, request)
    if (cancellation.outcome === 'canceled') {
      return {
        state: 'withdrawn',
        verdict,
        reason: `${reason} The stop request was withdrawn; murcottd keeps serving.`
      }
    }
    return {
      state: 'unsettled',
      verdict: 'live',
      reason: `${reason} murcottd already acted on the request and is still stopping.`
    }
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return {
      state: 'unsettled',
      verdict: 'unverifiable',
      reason: `${reason} Withdrawing the request gave no verifiable answer: ${errorMessage(error)}`
    }
  }
}

/** Completion can publish. Recovery first arbitrates with the listener over an unclaimed intent. */
export async function recoverFencedMurcottdStop(
  options: MurcottdSlotOptions,
  request: MurcottdManagedStopRequest
): Promise<MurcottdDecommissionStopSettlement> {
  const cancellation = await cancelRemoteMurcottdManagedStop(options, request)
  return cancellation.outcome === 'canceled'
    ? { state: 'withdrawn', verdict: 'live', reason: 'The unclaimed stop was withdrawn.' }
    : settleMurcottdDecommissionStop(options, request)
}
