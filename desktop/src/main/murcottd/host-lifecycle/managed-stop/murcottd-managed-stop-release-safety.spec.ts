import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  persistMurcottdCompletedStopReceipt,
  readMurcottdDaemonRetirementRecord
} from './murcottd-completed-stop-receipt'
import {
  claimMurcottdManagedStopDecision,
  readMurcottdManagedStopDecision
} from './murcottd-managed-stop-decision'
import { murcottdManagedStopRequestPath } from './murcottd-managed-stop-request'
import { completeMurcottdManagedStop } from './murcottd-managed-stop-completion'
import { prepareMurcottdManagedStop } from './murcottd-managed-stop-admission'
import { installMurcottdStopRequestListeners } from './murcottd-stop-request-listener'
import {
  MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS,
  MURCOTTD_SHUTDOWN_DEADLINE_MS,
  MURCOTTD_STOP_COMPLETION_BUDGET_MS
} from './murcottd-stop-deadlines'
import { installMurcottdShutdownSignals } from '../murcottd-lifecycle'
import { retireMurcottdDaemonIfIdle } from '../../daemon/murcottd-daemon-retirement'
import type { DaemonIdleRetirementResult } from '../../../daemon/providers/adapter/daemon-pty-runtime-state'
import type { MurcottdManagedStopRequest } from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from '../../../runtime/terminal/stop/terminal-update-admission'
import type { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import {
  installProviderRelayRoute,
  launchRelayedProviderProcess
} from '../../../provider-relay/app-provider-relays'
import { spawnRelayedCodexAppServerConnection } from '../../../codex/app-server/codex-app-server-connection'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeManagedStopRequest(
  root: string,
  overrides: Partial<MurcottdManagedStopRequest> = {}
): MurcottdManagedStopRequest {
  return {
    schemaVersion: 1,
    transactionId: '11111111-2222-4333-8444-555555555555',
    version: '1.5.0+abc1234',
    runtimeId: 'runtime-test-1',
    instance: {
      pid: process.pid,
      startedAtMs: 1_700_000_000_000,
      nonce: 'nonce-1',
      lockPath: join(root, 'murcottd.lock')
    },
    retireIdleDaemon: true,
    ...overrides
  }
}

function writeInstanceLock(request: MurcottdManagedStopRequest): void {
  writeFileSync(
    request.instance.lockPath,
    JSON.stringify({
      pid: request.instance.pid,
      startedAtMs: request.instance.startedAtMs,
      identity: 'murcottd-test-identity',
      version: request.version,
      acquiredAt: '2026-11-30T00:00:00.000Z',
      nonce: request.instance.nonce
    })
  )
}

afterEach(() => {
  installProviderRelayRoute(null)
  vi.useRealTimers()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('managed stop admission', () => {
  it('honors a committed dispatch after staged cleanup fails and admission expires', async () => {
    const request = makeManagedStopRequest(makeTempDir('murcott-managed-stop-cleanup-'), {
      schemaVersion: 2,
      admissionDeadline: 100
    })
    vi.resetModules()
    let failStagedCleanup = true
    vi.doMock('node:fs', async (importOriginal) => {
      const fs = await importOriginal<{ rmSync: typeof rmSync }>()
      const remove: typeof fs.rmSync = (path, options) => {
        if (failStagedCleanup && String(path).endsWith('.staged')) {
          failStagedCleanup = false
          throw new Error('staged decision is temporarily locked')
        }
        fs.rmSync(path, options)
      }
      return { ...fs, rmSync: remove }
    })
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { claimMurcottdManagedStopDecision: claim } =
        await import('./murcottd-managed-stop-decision')
      expect(claim(request, 'dispatched', () => true)).toBe('dispatched')
      expect(readMurcottdManagedStopDecision(request)).toBe('dispatched')
      expect(claim(request, 'dispatched', () => false)).toBe('dispatched')
    } finally {
      warning.mockRestore()
      vi.doUnmock('node:fs')
      vi.resetModules()
    }
  })

  it('cancels late requests after admission has reopened and claims a fresh fence', async () => {
    // Other shutdown tests exercise process-wide exit admission. Use a fresh host instance here.
    vi.resetModules()
    const { bindMurcottdStopTerminalAdmission } = await import('./murcottd-stop-terminal-admission')
    const { installMurcottdStopRequestListeners: listen } =
      await import('./murcottd-stop-request-listener')
    vi.useFakeTimers()
    const admission = new TerminalUpdateAdmission(async () => [])
    bindMurcottdStopTerminalAdmission(admission)
    const root = makeTempDir('murcott-managed-stop-delayed-')
    const original = makeManagedStopRequest(root, { schemaVersion: 2 })
    const request = { ...original, admissionDeadline: admission.close(100, original.transactionId) }
    writeInstanceLock(request)
    const requestPath = murcottdManagedStopRequestPath(request.instance)
    const stopped: MurcottdManagedStopRequest[] = []
    const listener = listen(
      (stop) => {
        if (stop) {
          stopped.push(stop)
        }
      },
      {
        installRoot: root,
        managedStop: {
          version: request.version,
          runtimeId: request.runtimeId,
          instance: request.instance
        },
        pollIntervalMs: 100
      }
    )
    try {
      await vi.advanceTimersByTimeAsync(110)
      ;(await admission.admit(undefined)).release()
      await expect(
        completeMurcottdManagedStop(request, {
          probeProcess: () => 'alive',
          startedAtMs: () => request.instance.startedAtMs,
          sleep: async () => {
            await vi.advanceTimersByTimeAsync(100)
          },
          attempts: 1
        })
      ).resolves.toBe('live')
      expect(readMurcottdManagedStopDecision(request)).toBe('canceled')
      expect(stopped).toEqual([])

      const transactionId = '11111111-2222-4333-8444-555555555553'
      const replacement = {
        ...request,
        transactionId,
        admissionDeadline: admission.close(500, transactionId)
      }
      admission.close(0, request.transactionId)
      admission.close(0)
      admission.close(2_000)
      writeFileSync(requestPath, JSON.stringify(replacement))
      await vi.advanceTimersByTimeAsync(100)
      expect(stopped).toEqual([replacement])
      expect(readMurcottdManagedStopDecision(replacement)).toBe('dispatched')
      await vi.advanceTimersByTimeAsync(500)
      await expect(admission.admit(undefined)).rejects.toBeInstanceOf(
        TerminalUpdateAdmissionClosedError
      )
    } finally {
      listener.close()
    }
  })

  it('refuses a Codex direct fallback paused after the daemon refused its spawn', async () => {
    const admission = new TerminalUpdateAdmission(async () => [])
    const atFallback = Promise.withResolvers<void>()
    const continueFallback = Promise.withResolvers<void>()
    let attempts = 0
    let relayRequested = false
    installTestRelay(
      async (type) => {
        relayRequested = type === 'relaySpawn'
        return { refused: 'unavailable' }
      },
      async () => {
        if (++attempts === 2) {
          atFallback.resolve()
          await continueFallback.promise
        }
        return (await admission.admit(undefined)).release
      }
    )
    const launch = spawnRelayedCodexAppServerConnection({
      chatKey: 'fenced-fallback',
      only: 'spawn'
    })(testLaunch())
    await Promise.race([atFallback.promise, launch])
    admission.close(5_000)
    continueFallback.resolve()
    await expect(launch).rejects.toBeInstanceOf(TerminalUpdateAdmissionClosedError)
    expect(relayRequested).toBe(true)
  })

  it('counts the launch through first attach and cleanup after that attach fails', async () => {
    vi.useFakeTimers()
    const admission = new TerminalUpdateAdmission(async () => [])
    const atAttach = Promise.withResolvers<void>()
    const finishAttach = Promise.withResolvers<never>()
    const atCleanup = Promise.withResolvers<void>()
    const finishCleanup = Promise.withResolvers<void>()
    installTestRelay(
      async (type) => {
        switch (type) {
          case 'relaySpawn':
            return {
              relayId: 'first-attach',
              pid: process.pid,
              daemonInstance: 'test-daemon',
              releaseUsersRecorded: true
            }
          case 'relayAttach':
            atAttach.resolve()
            return finishAttach.promise
          case 'relayClose':
            atCleanup.resolve()
            return finishCleanup.promise
          case 'relayList':
            return { relays: [], daemonInstance: 'test-daemon' }
        }
        throw new Error(`Unexpected relay request ${type}`)
      },
      async () => (await admission.admit(undefined)).release
    )
    const launch = launchRelayedProviderProcess(testLaunch(), {
      chatKey: 'pending-first-attach',
      markers: { agent: 'test', markers: [] },
      only: 'spawn'
    })
    await expect(Promise.race([atAttach.promise.then(() => 'attaching'), launch])).resolves.toBe(
      'attaching'
    )
    admission.close(5_000)
    const beforeAttach = admission.waitForSpawnsToSettle(100)
    await vi.advanceTimersByTimeAsync(100)
    await expect(beforeAttach).resolves.toBe(false)
    finishAttach.reject(new Error('first attach failed'))
    await expect(Promise.race([atCleanup.promise.then(() => 'cleaning'), launch])).resolves.toBe(
      'cleaning'
    )
    const beforeCleanup = admission.waitForSpawnsToSettle(100)
    await vi.advanceTimersByTimeAsync(100)
    await expect(beforeCleanup).resolves.toBe(false)
    finishCleanup.resolve()
    await expect(launch).resolves.toBeNull()
    await expect(admission.waitForSpawnsToSettle(0)).resolves.toBe(true)
  })
})

function testLaunch() {
  return { command: process.execPath, args: ['-e', ''], cwd: tmpdir() }
}

function installTestRelay(
  request: (type: string) => Promise<unknown>,
  admitSpawn: () => Promise<() => void>
): void {
  const client = {
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      providerRelay: true,
      providerRelayKeep: true,
      pid: process.pid,
      launchNonce: 'test-daemon'
    }),
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    request: async (type: string) =>
      type === 'probeProviderCwd' ? { outcome: 'ok' } : request(type)
  }
  installProviderRelayRoute({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the relay client's connected request surface is used.
    current: async () => client as unknown as DaemonClient,
    all: async () => [],
    appVersion: '1.0.0',
    idleStopMs: () => null,
    admitSpawn
  })
}

describe('managed-stop shutdown deadline safety (STA-20129)', () => {
  it('bounds claimed-stop preparation inside shutdown lifecycle under total caller budget and ignores late completion', async () => {
    vi.useFakeTimers()
    const root = makeTempDir('murcott-managed-stop-budget-')
    const request = makeManagedStopRequest(root)
    const lateRetire = Promise.withResolvers<{
      retirement: 'retired'
      liveSessions: 0
      reason: null
    }>()
    let observedSignal: AbortSignal | undefined
    const exits: number[] = []
    let stopCalled = false

    const requestShutdown = installMurcottdShutdownSignals(
      async () => {
        stopCalled = true
      },
      MURCOTTD_SHUTDOWN_DEADLINE_MS,
      { exit: (code) => exits.push(code) }
    )

    const listener = installMurcottdStopRequestListeners(
      (managedStop) =>
        requestShutdown(
          'stop request',
          undefined,
          0,
          managedStop
            ? {
                run: (signal) =>
                  prepareMurcottdManagedStop(
                    managedStop,
                    async (retireSignal) => {
                      observedSignal = retireSignal
                      return lateRetire.promise
                    },
                    () => {},
                    () => {},
                    signal
                  ),
                deadlineMs: MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS
              }
            : undefined
        ),
      {
        installRoot: root,
        managedStop: {
          version: request.version,
          runtimeId: request.runtimeId,
          instance: request.instance
        },
        pollIntervalMs: 100
      }
    )

    try {
      writeInstanceLock(request)
      writeFileSync(murcottdManagedStopRequestPath(request.instance), JSON.stringify(request))
      await vi.advanceTimersByTimeAsync(150)

      expect(readMurcottdManagedStopDecision(request)).toBe('dispatched')
      expect(stopCalled).toBe(false)
      expect(observedSignal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS)
      expect(observedSignal?.aborted).toBe(true)
      expect(stopCalled).toBe(true)
      expect(exits).toEqual([0])
      expect(
        MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS + MURCOTTD_SHUTDOWN_DEADLINE_MS
      ).toBeLessThan(MURCOTTD_STOP_COMPLETION_BUDGET_MS)

      lateRetire.resolve({ retirement: 'retired', liveSessions: 0, reason: null })
      await Promise.resolve()
      await Promise.resolve()
      expect(readMurcottdDaemonRetirementRecord(request)).toBeNull()

      const completed = persistMurcottdCompletedStopReceipt(
        request,
        new Date('2026-11-30T00:00:00Z')
      )
      expect(completed.retirement).toBe('unverifiable')
    } finally {
      listener.close()
    }
  })

  it('enforces the hard shutdown deadline under caller budget when both prepare and stop hang, retracting clean stop', async () => {
    vi.useFakeTimers()
    const exits: number[] = []
    let retracted = false
    const requestShutdown = installMurcottdShutdownSignals(
      () => new Promise<void>(() => {}),
      MURCOTTD_SHUTDOWN_DEADLINE_MS,
      { exit: (code) => exits.push(code) }
    )

    const started = requestShutdown(
      'stop request',
      () => {
        retracted = true
      },
      0,
      {
        run: () => new Promise<void>(() => {}),
        deadlineMs: MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS
      }
    )
    expect(started).toBe(true)
    expect(requestShutdown('SIGTERM')).toBe(false)

    await vi.advanceTimersByTimeAsync(
      MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS + MURCOTTD_SHUTDOWN_DEADLINE_MS
    )
    expect(retracted).toBe(true)
    expect(exits).toEqual([1])
  })

  it('enforces the 15-second shutdown budget from entry into stop() even when preparation finishes immediately', async () => {
    vi.useFakeTimers()
    const exits: number[] = []
    let retracted = false
    const requestShutdown = installMurcottdShutdownSignals(
      () => new Promise<void>(() => {}),
      MURCOTTD_SHUTDOWN_DEADLINE_MS,
      { exit: (code) => exits.push(code) }
    )

    expect(
      requestShutdown(
        'stop request',
        () => {
          retracted = true
        },
        0,
        {
          run: async () => {},
          deadlineMs: MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS
        }
      )
    ).toBe(true)

    await vi.advanceTimersByTimeAsync(MURCOTTD_SHUTDOWN_DEADLINE_MS)
    expect(retracted).toBe(true)
    expect(exits).toEqual([1])
  })

  it('prevents aborted or superseded retirement replies from releasing another operation fence while still proving late retirement', async () => {
    vi.useFakeTimers()
    const firstReply = Promise.withResolvers<DaemonIdleRetirementResult>()
    const firstRelease = vi.fn()
    const firstCount = vi.fn(async () => 0)

    const firstAttempt = retireMurcottdDaemonIfIdle({
      request: () => firstReply.promise,
      releaseFence: firstRelease,
      countLiveSessions: firstCount,
      timeoutMs: 25.5
    })

    await vi.advanceTimersByTimeAsync(25)
    const firstOutcome = await firstAttempt
    expect(firstOutcome.retirement).toBe('unverifiable')
    expect(firstRelease).not.toHaveBeenCalled()
    expect(firstOutcome.lateRetirement).toBeDefined()

    // Start a second retirement operation while the first reply is still pending.
    const secondReply = Promise.withResolvers<DaemonIdleRetirementResult>()
    const secondRelease = vi.fn()
    const secondAttempt = retireMurcottdDaemonIfIdle({
      request: () => secondReply.promise,
      releaseFence: secondRelease,
      countLiveSessions: async () => 0,
      timeoutMs: 5_000
    })

    // First attempt's late refusal must not release the second operation's fence.
    firstReply.resolve({ state: 'busy', liveSessions: 1 })
    await expect(firstOutcome.lateRetirement).resolves.toBe(false)
    expect(firstRelease).not.toHaveBeenCalled()
    expect(secondRelease).not.toHaveBeenCalled()

    // Second attempt's own definitive refusal still releases its fence.
    secondReply.resolve({ state: 'busy', liveSessions: 1 })
    await expect(secondAttempt).resolves.toMatchObject({ retirement: 'live', liveSessions: 1 })
    expect(secondRelease).toHaveBeenCalledTimes(1)

    // Aborted retirement with late retiring reply proves retirement to recovery without touching fence.
    const controller = new AbortController()
    const lateRetiring = Promise.withResolvers<DaemonIdleRetirementResult>()
    const abortedRelease = vi.fn()
    const abortedCount = vi.fn(async () => 0)
    const abortedAttempt = retireMurcottdDaemonIfIdle({
      signal: controller.signal,
      request: () => lateRetiring.promise,
      releaseFence: abortedRelease,
      countLiveSessions: abortedCount,
      timeoutMs: 5_000
    })
    controller.abort()
    const abortedOutcome = await abortedAttempt
    expect(abortedOutcome.retirement).toBe('unverifiable')
    expect(abortedCount).not.toHaveBeenCalled()
    expect(abortedRelease).not.toHaveBeenCalled()

    lateRetiring.resolve({ state: 'retiring' })
    await expect(abortedOutcome.lateRetirement).resolves.toBe(true)
    expect(abortedRelease).not.toHaveBeenCalled()
  })

  it('withdraws an unclaimed canceled stop request so a later transaction can claim shutdown', async () => {
    vi.useFakeTimers()
    const root = makeTempDir('murcott-managed-stop-cancel-')
    const canceledRequest = makeManagedStopRequest(root, {
      transactionId: '11111111-2222-4333-8444-555555555551'
    })
    const followUpRequest = makeManagedStopRequest(root, {
      transactionId: '11111111-2222-4333-8444-555555555552'
    })
    const received: MurcottdManagedStopRequest[] = []

    writeInstanceLock(canceledRequest)
    expect(claimMurcottdManagedStopDecision(canceledRequest, 'canceled')).toBe('canceled')
    const requestPath = murcottdManagedStopRequestPath(canceledRequest.instance)
    writeFileSync(requestPath, JSON.stringify(canceledRequest))

    const listener = installMurcottdStopRequestListeners(
      (managedStop) => {
        if (managedStop) {
          received.push(managedStop)
        }
      },
      {
        installRoot: root,
        managedStop: {
          version: canceledRequest.version,
          runtimeId: canceledRequest.runtimeId,
          instance: canceledRequest.instance
        },
        pollIntervalMs: 100
      }
    )

    try {
      expect(existsSync(requestPath)).toBe(false)
      expect(received).toHaveLength(0)

      writeFileSync(requestPath, JSON.stringify(followUpRequest))
      await vi.advanceTimersByTimeAsync(150)

      expect(readMurcottdManagedStopDecision(followUpRequest)).toBe('dispatched')
      expect(received.map((item) => item.transactionId)).toEqual([followUpRequest.transactionId])
    } finally {
      listener.close()
    }
  })
})
