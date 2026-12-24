// Journal instance-bound stop under the activation fence; refuse live/unknown terminal census and deactivate only after proven exit.
import { randomUUID } from 'node:crypto'
import type { MurcottdActivationRecord } from '../activation/murcottd-activation-record'
import {
  readMurcottdActivationRecord,
  writeMurcottdActivationRecord
} from '../activation/murcottd-activation-record-store'
import { sameMurcottdActivationRecord } from '../activation/murcottd-activation-transaction'
import { writeMurcottdActivationTransaction } from '../activation/murcottd-activation-transaction-store'
import { withMurcottdActivationLock } from '../activation/murcottd-activation-lock'
import { murcottdActivationFenceRefusal } from '../activation/murcottd-activation-fence-hold'
import { runFencedStop } from '../activation/murcottd-fenced-stop'
import {
  committedMurcottdDecommissionRecord,
  createMurcottdDecommissionTransaction,
  withMurcottdDecommissionProcessExited,
  withMurcottdDecommissionStopDispatched
} from '../lifecycle/murcottd-decommission-transaction'
import {
  createMurcottdManagedStopRequest,
  readRemoteMurcottdManagedStopTarget
} from '../lifecycle/murcottd-managed-remote-stop'
import { settleMurcottdDecommissionStop } from '../lifecycle/murcottd-decommission-stop'
import type { MurcottdSlotOptions } from '../activation/murcottd-recovery-slot'
import type { MurcottdDecommissionResult } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-decommission'
import {
  describeMurcottdLiveWork,
  MURCOTTD_UPDATE_ADMISSION_FENCE_MS,
  type MurcottdTerminalCensus
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { MurcottdTerminalCensusRequestOptions } from '../lifecycle/murcottd-terminal-census-client'

type MurcottdDecommissionOptions = MurcottdSlotOptions & {
  /** Refuse if the host record changed since caller review. */
  record: MurcottdActivationRecord
  /** Fresh census must prove no live or uncounted terminals. */
  census: MurcottdTerminalCensus
  fencedCensus?: (options: MurcottdTerminalCensusRequestOptions) => Promise<MurcottdTerminalCensus>
  now?: () => Date
}

type Refusal = Extract<MurcottdDecommissionResult, { outcome: 'refused' }>

function refuse(verdict: Refusal['verdict'], code: string, reason: string): Refusal {
  return { outcome: 'refused', verdict, code, reason }
}

function censusRefusal(census: MurcottdTerminalCensus): Refusal | null {
  if (census.liveSessions === null) {
    return refuse(
      'unverifiable',
      'murcottd_decommission_census_unavailable',
      'The terminal daemon did not answer a session count, so decommissioning could end ' +
        'running work. Retry when the host answers.'
    )
  }
  if (census.liveSessions > 0) {
    return refuse(
      'live',
      'murcottd_decommission_terminals_running',
      `This host still has ${describeMurcottdLiveWork(census.liveSessions, census.liveRelays)}. ` +
        'Close them before decommissioning the server.'
    )
  }
  return null
}

export async function decommissionRemoteMurcottd(
  options: MurcottdDecommissionOptions
): Promise<MurcottdDecommissionResult> {
  const now = options.now ?? ((): Date => new Date())
  return withMurcottdActivationLock(
    options,
    async (lock) => {
      const record = await readMurcottdActivationRecord(options)
      if (!sameMurcottdActivationRecord(record, options.record)) {
        return refuse(
          'unverifiable',
          'murcottd_decommission_record_changed',
          'The host activation record changed since it was reviewed. Refresh and try again.'
        )
      }
      const activeVersion = record.active
      if (!activeVersion) {
        return refuse(
          'unverifiable',
          'murcottd_decommission_nothing_active',
          'No murcottd version is active on this host, so there is nothing to decommission.'
        )
      }
      const census = censusRefusal(options.census)
      if (census) {
        return census
      }
      const target = await readRemoteMurcottdManagedStopTarget(options, activeVersion)
      if (target.state === 'refused') {
        return refuse(target.verdict, target.code, target.reason)
      }

      let transaction = createMurcottdDecommissionTransaction({
        transactionId: randomUUID(),
        recordBefore: { ...record, active: activeVersion },
        now: now()
      })
      const prepared = transaction
      const prepare = () => writeMurcottdActivationTransaction(options, prepared)
      const stale = (): Refusal =>
        refuse(
          'unverifiable',
          'murcottd_decommission_census_stale',
          'The terminal count may have gone stale before stopping the server. Retry when ready.'
        )
      const dispatch = async (admissionDeadline?: number, stillFenced?: () => boolean) => {
        lock.retainOnError()
        const stopRequest = createMurcottdManagedStopRequest(
          target.context,
          transaction.transactionId,
          admissionDeadline
        )
        // Persist the exact request before the command may deliver it.
        transaction = withMurcottdDecommissionStopDispatched(prepared, stopRequest, now())
        await writeMurcottdActivationTransaction(options, transaction)
        if (stillFenced && !stillFenced()) {
          await prepare()
          return { state: 'stale' as const }
        }
        return settleMurcottdDecommissionStop(options, stopRequest, stillFenced)
      }
      let settlement: Awaited<ReturnType<typeof dispatch>>
      const count = options.fencedCensus
      if (target.fencedManagedStop && count) {
        const fenced = await runFencedStop({
          admissionFenceId: transaction.transactionId,
          recountCensus: (admissionFenceId) =>
            count({ admissionFenceId, closeAdmissionForMs: MURCOTTD_UPDATE_ADMISSION_FENCE_MS }),
          releaseIncumbentAdmission: async (admissionFenceId) => {
            await count({ admissionFenceId, closeAdmissionForMs: 0 })
          },
          now: () => now().getTime(),
          refuse: (recount) => censusRefusal(recount) ?? fencedCensusRefusal(recount),
          prepare,
          stale,
          stop: (stillFenced, deadline) => dispatch(deadline, stillFenced),
          stopMayHaveBeenSent: (result) => result.state === 'unsettled' || result.state === 'exited'
        })
        if ('refused' in fenced) {
          return fenced.refused
        }
        settlement = fenced.stopped
      } else {
        await prepare()
        settlement = await dispatch()
      }
      if (settlement.state === 'stale') {
        return stale()
      }
      if (settlement.state === 'withdrawn') {
        return refuse(settlement.verdict, 'murcottd_decommission_stop_withdrawn', settlement.reason)
      }
      if (settlement.state === 'unsettled') {
        lock.retain()
        return refuse(settlement.verdict, 'murcottd_decommission_stop_unsettled', settlement.reason)
      }
      transaction = withMurcottdDecommissionProcessExited(transaction, now())
      await writeMurcottdActivationTransaction(options, transaction)
      await writeMurcottdActivationRecord(options, committedMurcottdDecommissionRecord(transaction))
      return {
        outcome: 'decommissioned',
        version: activeVersion,
        retirement: settlement.retirement
      }
    },
    async () => {
      const refusal = await murcottdActivationFenceRefusal(options, 'stop')
      return refuse('unverifiable', refusal.code, refusal.reason)
    }
  )
}

function fencedCensusRefusal(census: MurcottdTerminalCensus): Refusal | null {
  if (!census.admissionClosedUntil || census.chatSessions == null) {
    return refuse(
      'unverifiable',
      'murcottd_decommission_census_unavailable',
      'The server could not fence new launches and count live work. Retry when the host answers.'
    )
  }
  if (census.chatSessions > 0) {
    return refuse(
      'live',
      'murcottd_decommission_chats_running',
      'Chats are still running on this host. Close them before decommissioning the server.'
    )
  }
  return null
}
