/**
 * The stop half of restarting an idle murcottd in place: under the host lock, recount with terminal
 * admission closed, and stop only at zero terminals, retiring the idle daemon with it. The caller
 * wakes the slot again over its own transport (an SSH restart, or a WSL host relaunch).
 */
import { randomUUID } from 'node:crypto'
import {
  withMurcottdActivationLock,
  type MurcottdActivationLockControl
} from '../activation/murcottd-activation-lock'
import { readMurcottdActivationRecord } from '../activation/murcottd-activation-record-store'
import { runFencedStop, type updateTerminalCounts } from '../activation/murcottd-fenced-stop'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { MurcottdSlotOptions } from '../activation/murcottd-recovery-slot'
import {
  createMurcottdManagedStopRequest,
  readRemoteMurcottdManagedStopTarget
} from './murcottd-managed-remote-stop'
import { stopIncumbentBehindTerminalBarrier } from './murcottd-rollback-terminal-barrier'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

const stopTranslate = () => getRuntimeDesktopSurface().translateNotification ?? englishTranslate

export type MurcottdIdleRestartStop =
  | { state: 'retired'; version: string }
  /** The surviving daemon still spawns terminals with old attribution. */
  | { state: 'daemon-kept'; version: string; reason: string }
  /** Serving or possibly stopping; do not start another instance. */
  | { state: 'kept'; reason: string; mayBeStopping?: true }
  | { state: 'terminals-running'; liveSessions: number | null; liveRelays?: number | null }

type RestartCounts = Pick<
  ReturnType<typeof updateTerminalCounts>,
  'recountCensus' | 'releaseIncumbentAdmission'
> & {
  /** Other live work on the fenced recount that keeps the server serving, as the kept reason. */
  refuseOtherWork?: (census: MurcottdTerminalCensus) => string | null
}

/** Stops the active murcottd only if a fenced recount proves zero terminals. */
export async function stopIdleMurcottdForRestart(
  slot: MurcottdSlotOptions,
  counts: RestartCounts
): Promise<MurcottdIdleRestartStop> {
  return await withMurcottdActivationLock(
    slot,
    (lock) => recountThenStop(slot, lock, counts),
    (): MurcottdIdleRestartStop => {
      const translate = stopTranslate()
      return {
        state: 'kept',
        reason: translate(
          'settings.recoverServer.errors.busy',
          'An update, rollback or recovery holds this host; try again when it finishes.'
        )
      }
    }
  )
}

/** Only the host lock holder may close/reopen admission, preserving other runs' fences. */
async function recountThenStop(
  slot: MurcottdSlotOptions,
  lock: MurcottdActivationLockControl,
  counts: RestartCounts
): Promise<MurcottdIdleRestartStop> {
  // Check the slot under the lock before asking that same runtime for a fence.
  const active = (await readMurcottdActivationRecord(slot)).active
  if (!active) {
    const translate = stopTranslate()
    return {
      state: 'kept',
      reason: translate(
        'settings.recoverServer.errors.noActivatedServer',
        'This host has no activated Murcott server.'
      )
    }
  }
  const target = await readRemoteMurcottdManagedStopTarget(slot, active)
  if (target.state === 'refused') {
    return { state: 'kept', reason: target.reason }
  }
  const transactionId = randomUUID()
  const fenced = await runFencedStop({
    ...counts,
    admissionFenceId: target.fencedManagedStop ? transactionId : undefined,
    now: Date.now,
    refuse: (census): MurcottdIdleRestartStop | null => {
      if (census.liveSessions !== 0) {
        return {
          state: 'terminals-running',
          liveSessions: census.liveSessions,
          liveRelays: census.liveRelays
        }
      }
      const translate = stopTranslate()
      const otherWork =
        counts.refuseOtherWork?.(census) ??
        ((census.chatSessions ?? 0) > 0
          ? translate(
              'settings.recoverServer.errors.chatsRunning',
              'Chats are running on this server. Close them before restarting it.'
            )
          : target.fencedManagedStop && census.chatSessions !== 0
            ? translate(
                'settings.recoverServer.errors.unverifiedRunningChats',
                'Murcott could not verify that the server has no running chats. Retry when the host answers.'
              )
            : null)
      return otherWork === null ? null : { state: 'kept', reason: otherWork }
    },
    stale: (): MurcottdIdleRestartStop => staleCountResult(),
    stop: (stillFenced, deadline) =>
      stopRetiringIdleDaemon(
        slot,
        lock,
        createMurcottdManagedStopRequest(target.context, transactionId, deadline),
        stillFenced
      ),
    // Woken servers start with admission open; only unsent stops need reopening.
    stopMayHaveBeenSent: (outcome) =>
      outcome.state === 'retired' ||
      outcome.state === 'daemon-kept' ||
      (outcome.state === 'kept' && outcome.mayBeStopping === true)
  })
  return 'refused' in fenced ? fenced.refused : fenced.stopped
}

function staleCountResult(): MurcottdIdleRestartStop {
  const translate = stopTranslate()
  return {
    state: 'kept',
    reason: translate(
      'settings.recoverServer.errors.terminalCountStale',
      'The terminal count went stale before the stop. Restart again.'
    )
  }
}

async function stopRetiringIdleDaemon(
  slot: MurcottdSlotOptions,
  lock: MurcottdActivationLockControl,
  request: ReturnType<typeof createMurcottdManagedStopRequest>,
  stillFenced: () => boolean
): Promise<MurcottdIdleRestartStop> {
  const barrier = await stopIncumbentBehindTerminalBarrier(slot, request, stillFenced)
  switch (barrier.state) {
    case 'retired':
      return { state: 'retired', version: request.version }
    case 'unproven': {
      const translate = stopTranslate()
      return {
        state: 'daemon-kept',
        version: request.version,
        reason: translate(
          'settings.recoverServer.errors.daemonKeptRunning',
          'This host’s Murcott server restarted, but its terminal daemon kept running because a terminal was open at the stop, so terminals may still lack local network access.'
        )
      }
    }
    case 'unsettled':
      // Recovery must retain the fence while murcottd may still be stopping.
      lock.retain()
      return { state: 'kept', reason: barrier.reason, mayBeStopping: true }
    case 'withdrawn':
      return { state: 'kept', reason: barrier.reason }
  }
}
