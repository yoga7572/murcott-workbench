// Pre-stop census can go stale; only fenced idle-daemon retirement proves snapshot replacement safe.
import {
  readRemoteMurcottdManagedStopTarget,
  type MurcottdManagedStopTarget
} from './murcottd-managed-remote-stop'
import { settleMurcottdDecommissionStop } from './murcottd-decommission-stop'
import type { MurcottdSlotOptions } from '../activation/murcottd-recovery-slot'
import type { MurcottdManagedStopRequest } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'

type MurcottdRollbackBarrier =
  | { state: 'retired' }
  | { state: 'withdrawn'; reason: string }
  /** Stop underway or unconfirmed; retain the fence. */
  | { state: 'unsettled'; reason: string }
  /** Exit without proof of idle terminals requires restarting the incumbent. */
  | { state: 'unproven'; reason: string }

export async function readMurcottdRollbackBarrierTarget(
  options: MurcottdSlotOptions,
  version: string
): Promise<MurcottdManagedStopTarget> {
  const target = await readRemoteMurcottdManagedStopTarget(options, version)
  return target.state === 'ready'
    ? target
    : {
        ...target,
        code: 'murcottd_rollback_terminal_barrier_unavailable',
        reason:
          `${target.reason} A rollback needs murcottd to prove no terminal runs at its stop; ` +
          'nothing was changed.'
      }
}

export async function stopIncumbentBehindTerminalBarrier(
  options: MurcottdSlotOptions,
  request: MurcottdManagedStopRequest,
  stillFenced: () => boolean
): Promise<MurcottdRollbackBarrier> {
  const settlement = await settleMurcottdDecommissionStop(options, request, stillFenced)
  if (settlement.state === 'withdrawn' || settlement.state === 'unsettled') {
    return { state: settlement.state, reason: settlement.reason }
  }
  if (settlement.retirement === 'retired') {
    return { state: 'retired' }
  }
  return {
    state: 'unproven',
    reason:
      `murcottd ${request.version} stopped, but its terminal daemon reported ` +
      `${settlement.retirement} work at the stop, so the older snapshot was not restored.`
  }
}

type MurcottdRollbackBarrierRefusal = {
  outcome: 'refused' | 'failed'
  code: string
  reason: string
  retainFence: boolean
  restartIncumbent: boolean
}

/** Only retired daemons permit replacing current state with an older snapshot. */
export function rollbackBarrierRefusal(
  barrier: MurcottdRollbackBarrier
): MurcottdRollbackBarrierRefusal | null {
  switch (barrier.state) {
    case 'retired':
      return null
    case 'withdrawn':
      return {
        outcome: 'failed',
        code: 'murcottd_rollback_stop_withdrawn',
        reason: barrier.reason,
        retainFence: false,
        restartIncumbent: false
      }
    case 'unsettled':
      return {
        outcome: 'failed',
        code: 'murcottd_rollback_stop_incomplete',
        reason: `${barrier.reason} Nothing was restored.`,
        retainFence: true,
        restartIncumbent: false
      }
    case 'unproven':
      return {
        outcome: 'refused',
        code: 'murcottd_rollback_terminals_at_stop',
        reason: barrier.reason,
        retainFence: false,
        restartIncumbent: true
      }
  }
}
