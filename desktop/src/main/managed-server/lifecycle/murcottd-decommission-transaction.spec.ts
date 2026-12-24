import { describe, expect, it } from 'vitest'
import {
  parseMurcottdActivationTransaction,
  planMurcottdTransactionRecovery,
  serializeMurcottdActivationTransaction
} from '../activation/murcottd-activation-transaction'
import {
  committedMurcottdDecommissionRecord,
  createMurcottdDecommissionTransaction,
  withMurcottdDecommissionProcessExited,
  withMurcottdDecommissionStopDispatched
} from './murcottd-decommission-transaction'
import { FakeMurcottdHost, NEW } from '../activation/murcottd-activation-host-test-harness'
import type { MurcottdManagedStopRequest } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'

const T = new Date('2026-02-02T00:00:00.000Z')
const ID = '7f1c2a7e-6c1b-4a8e-9f0e-0a1b2c3d4e5f'
const before = { ...FakeMurcottdHost.newRecord(), active: NEW }
const prepared = createMurcottdDecommissionTransaction({
  transactionId: ID,
  recordBefore: before,
  now: T
})
const request: MurcottdManagedStopRequest = {
  schemaVersion: 1,
  transactionId: ID,
  version: NEW,
  runtimeId: 'runtime-1',
  instance: {
    pid: 42,
    startedAtMs: 5,
    nonce: 'nonce',
    lockPath: '/home/u/.murcott-shell/murcottd.lock'
  },
  retireIdleDaemon: true
}
const dispatched = withMurcottdDecommissionStopDispatched(prepared, request, T)
const exited = withMurcottdDecommissionProcessExited(dispatched, T)

describe('the decommission journal entry', () => {
  it('journals a recordAfter released desktops still read, and commits the app version', () => {
    // Frozen validation from released desktops must continue accepting new stop journals.
    const releasedDefect = (journal: typeof prepared): string | null => {
      const b = journal.recordBefore
      const deactivated = {
        schemaVersion: 1,
        active: null,
        previous: b.active,
        activatedAt: null,
        snapshot: null
      }
      return `${JSON.stringify(journal.recordAfter, null, 2)}\n` ===
        `${JSON.stringify(deactivated, null, 2)}\n`
        ? null
        : 'recordAfter is not the deactivated recordBefore'
    }
    const versionedBefore = { ...before, activeAppVersion: '1.5.0', rolledBackFrom: '0.9.0+ff01' }
    const versioned = createMurcottdDecommissionTransaction({
      transactionId: ID,
      recordBefore: versionedBefore,
      now: T
    })
    const journal = JSON.parse(serializeMurcottdActivationTransaction(versioned))
    expect(releasedDefect(journal)).toBeNull()
    const interrupted = withMurcottdDecommissionProcessExited(
      withMurcottdDecommissionStopDispatched(versioned, request, T),
      T
    )
    const stored = parseMurcottdActivationTransaction(
      serializeMurcottdActivationTransaction(interrupted)
    )
    if (stored.state !== 'ok') {
      throw new Error('Expected the persisted decommission transaction to be readable')
    }
    expect(planMurcottdTransactionRecovery(stored.transaction, versionedBefore)).toMatchObject({
      action: 'confirm-decommissioned',
      record: { active: null, activeAppVersion: '1.5.0', rolledBackFrom: '0.9.0+ff01' }
    })
    expect(committedMurcottdDecommissionRecord(versioned)).toMatchObject({
      previous: NEW,
      activeAppVersion: '1.5.0'
    })
  })

  it.each([
    ['a dispatched phase without its request', { ...dispatched, request: null }],
    ['a request before dispatch', { ...prepared, request }],
    [
      'a request for another transaction',
      {
        ...dispatched,
        request: { ...request, transactionId: '5a7e1f0c-3b2d-4e6f-9a8b-7c6d5e4f3a2b' }
      }
    ],
    [
      'a request for another version',
      { ...dispatched, request: { ...request, version: '0.9.0+ff01' } }
    ],
    ['a recordAfter that still serves', { ...prepared, recordAfter: before }]
  ])('reads %s as unreadable, keeping the fence', (_name, transaction) => {
    expect(parseMurcottdActivationTransaction(JSON.stringify(transaction))).toMatchObject({
      state: 'unreadable'
    })
  })

  it('plans recovery from what the host is known to have done', () => {
    const after = prepared.recordAfter
    expect(planMurcottdTransactionRecovery(prepared, before)).toEqual({
      action: 'keep-serving',
      version: NEW
    })
    expect(planMurcottdTransactionRecovery(dispatched, before)).toEqual({
      action: 'resume-stop',
      request,
      record: after
    })
    expect(planMurcottdTransactionRecovery(exited, before)).toEqual({
      action: 'confirm-decommissioned',
      version: NEW,
      record: after
    })
    expect(planMurcottdTransactionRecovery(dispatched, after)).toEqual({
      action: 'confirm-decommissioned',
      version: NEW,
      record: null
    })
    expect(planMurcottdTransactionRecovery(dispatched, { ...after, previous: null })).toMatchObject(
      {
        action: 'refuse'
      }
    )
  })
})
