import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { MurcottdSlotOptions } from '../../managed-server/activation/murcottd-recovery-slot'
import type { MurcottdRemoteContext } from '../../managed-server/install/murcottd-remote-context'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { WslMurcottdHostTarget } from './wsl-murcottd-host-target'
import type { WslMurcottdIncumbent } from './wsl-murcottd-incumbent'
import { MurcottdLaunchBlockedError } from '../../managed-server/activation/murcottd-launch-blocked'
import { retryableConnectFailure } from '../host-lifecycle/wsl-host-connect-failure'

const { stopIncumbent, wakeStoppedManagedMurcottd } = vi.hoisted(() => ({
  stopIncumbent: vi.fn(),
  wakeStoppedManagedMurcottd: vi.fn()
}))
// The real fenced stop runs; only the lock, record and remote stop are faked.
vi.mock('../../managed-server/activation/murcottd-activation-lock', () => ({
  withMurcottdActivationLock: async (_slot: unknown, run: (lock: unknown) => unknown) =>
    await run({ retain: () => {} })
}))
vi.mock('../../managed-server/activation/murcottd-activation-record-store', () => ({
  readMurcottdActivationRecord: async () => ({ active: '1.4.269' })
}))
vi.mock(
  import('../../managed-server/lifecycle/murcottd-managed-remote-stop'),
  async (original) => ({
    ...(await original()),
    readRemoteMurcottdManagedStopTarget: async () => ({
      state: 'ready',
      fencedManagedStop: true,
      context: {
        version: '1.4.269',
        runtimeId: 'test-runtime',
        instance: {
          pid: 1,
          startedAtMs: 2000,
          nonce: 'test-start',
          lockPath: '/home/qa/.murcott-shell/murcottd.lock'
        }
      }
    })
  })
)
vi.mock('../../managed-server/lifecycle/murcottd-rollback-terminal-barrier', () => ({
  stopIncumbentBehindTerminalBarrier: stopIncumbent
}))
vi.mock('../../managed-server/lifecycle/murcottd-managed-wake', () => ({
  wakeStoppedManagedMurcottd
}))

const { relaunchAsWslHost } = await import('./wsl-murcottd-host-relaunch')

const IDLE: MurcottdTerminalCensus = {
  liveSessions: 0,
  startedSinceActivation: 0,
  daemonProtocolVersion: null,
  inProcessSessions: 0,
  chatSessions: 0,
  answered: true
}

let environment = 0

function relaunch(census: MurcottdTerminalCensus, recounted: MurcottdTerminalCensus = census) {
  const incumbent: WslMurcottdIncumbent = {
    census,
    readiness: null,
    recount: async () => ({ ...recounted, admissionClosedUntil: 60_000 }),
    releaseAdmission: async () => {}
  }
  // Restarts are remembered per environment for the session; keep cases independent.
  environment += 1
  return relaunchAsWslHost({
    environmentId: `wsl-${environment}`,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed incumbent read and stop never touch the context.
    context: {} as MurcottdRemoteContext<WslMurcottdHostTarget>,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked lock, record, stop and wake never read the slot.
    slot: {} as MurcottdSlotOptions,
    fullVersion: '1.4.269',
    paired: null,
    moveRunning: false,
    readIncumbent: async () => incumbent,
    reprobe: async () => ({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relaunch only passes readiness through.
      readiness: {} as ServeReadiness,
      launch: 'wsl-host' as const
    })
  })
}

describe('relaunchAsWslHost', () => {
  beforeEach(() => {
    stopIncumbent.mockReset()
    wakeStoppedManagedMurcottd.mockReset()
    stopIncumbent.mockResolvedValue({ state: 'retired' })
    wakeStoppedManagedMurcottd.mockResolvedValue({ outcome: 'started' })
  })

  it('restarts a server with no terminals and no chats', async () => {
    const result = await relaunch(IDLE)
    expect(result).toMatchObject({ ready: true, deferredUpdate: null })
    expect(stopIncumbent).toHaveBeenCalledTimes(1)
    expect(wakeStoppedManagedMurcottd).toHaveBeenCalledTimes(1)
  })

  it('keeps a server running a native chat with no terminals', async () => {
    const result = await relaunch({ ...IDLE, chatSessions: 1 })
    expect(result).toMatchObject({
      ready: true,
      deferredUpdate: { reason: expect.stringContaining('1 chat runs on it') }
    })
    expect(stopIncumbent).not.toHaveBeenCalled()
  })

  it('treats a server that cannot report its chats as running one', async () => {
    const { chatSessions: _, ...older } = IDLE
    for (const census of [older, { ...IDLE, chatSessions: null }]) {
      const result = await relaunch(census)
      expect(result).toMatchObject({
        ready: true,
        deferredUpdate: { reason: expect.stringContaining('could not tell whether a chat runs') }
      })
    }
    expect(stopIncumbent).not.toHaveBeenCalled()
  })

  it('keeps the server when a chat starts before the fenced recount', async () => {
    const result = await relaunch(IDLE, { ...IDLE, chatSessions: 2 })
    expect(result).toMatchObject({
      ready: true,
      deferredUpdate: { reason: expect.stringContaining('2 chats run on it') }
    })
    expect(stopIncumbent).not.toHaveBeenCalled()
    expect(wakeStoppedManagedMurcottd).not.toHaveBeenCalled()
  })

  // The restart's wake met an interrupted activation whose relaunch the slot guard refused for
  // good: the typed refusal reaches the reconnect ladder, which stops on it.
  it('rethrows a lasting slot-guard refusal from the restart typed', async () => {
    const lasting = new MurcottdLaunchBlockedError('S2', false, { context: 'recovery' })
    wakeStoppedManagedMurcottd.mockResolvedValue({
      outcome: 'recovery-refused',
      reason: lasting.message,
      launchBlocked: lasting
    })
    const error = await relaunch(IDLE).catch((caught: unknown) => caught)
    expect(error).toBe(lasting)
    expect(retryableConnectFailure('Ubuntu', error)).toBe(lasting)
  })
})
