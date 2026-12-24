// A recovery launch the slot guard refuses must say why, and only a mutex wait stays a silent retry.
import { spawnSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ExecCommandModule from '../../ssh/remote-exec/remote-exec-command'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { sshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import type * as InstallLockModule from '../install/remote-install-lock'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import type { MurcottdHostTransport } from '../install/murcottd-host-transport'
import { posixSlotLaunchGuardCommands } from '../install/murcottd-remote-pid-marker'
import { FakeMurcottdHost, NEW, OLD } from './murcottd-activation-host-test-harness'
import { recoverInterruptedMurcottdActivation } from './murcottd-activation-recovery'
import { wakeStoppedManagedMurcottd } from '../lifecycle/murcottd-managed-wake'
import {
  murcottdActivationTransactionRoot,
  serializeMurcottdActivationTransaction
} from './murcottd-activation-transaction'
import {
  createMurcottdActivationTransaction,
  withMurcottdActivationIncumbentStopped
} from './murcottd-activation-transaction-transitions'
import { emptyMurcottdActivationRecord, withActivatedVersion } from './murcottd-activation-record'
import {
  describeMurcottdLaunchBlocked,
  murcottdLaunchBlockStreakKey,
  endMurcottdLaunchBlockStreak,
  murcottdLaunchBlockClearsItself,
  murcottdLaunchBlockedReason,
  MurcottdLaunchBlockedError,
  murcottdRecoveryRefusalError,
  setMurcottdLaunchBlockClockForTests
} from './murcottd-launch-blocked'
import { murcottdLaunchCommand } from '../install/murcottd-remote-launch'

const transport = vi.hoisted(
  (): { host: FakeMurcottdHost | null; launchBlocked: string | null } => ({
    host: null,
    launchBlocked: null
  })
)
vi.mock('../../ssh/remote-exec/remote-exec-command', async (original) => {
  const actual = await original<typeof ExecCommandModule>()
  return {
    ...actual,
    execCommand: async (_conn: unknown, command: string) => {
      // The slot launch guard refuses before spawning, as on a host it cannot prove ownerless.
      if (transport.launchBlocked === 'GENERIC' && command.includes('nohup')) {
        throw new Error('The connection to the host dropped.')
      }
      if (transport.launchBlocked !== null && command.includes('nohup')) {
        throw actual.sshCommandExitError(
          command,
          1,
          `MURCOTTD_LAUNCH_BLOCKED\nMURCOTTD_LAUNCH_BLOCKED_REASON=${transport.launchBlocked}\n`
        )
      }
      return transport.host?.exec(command)
    }
  }
})
vi.mock('../install/remote-install-lock', async (original) => ({
  ...(await original<typeof InstallLockModule>()),
  acquireInstallLock: async (...args: Parameters<typeof InstallLockModule.acquireInstallLock>) => {
    if (!transport.host?.acquireFence(args[3])) {
      throw new RemoteInstallLockBusyError(args[1], 0)
    }
  }
}))

const describeOnPosix = process.platform === 'win32' ? describe.skip : describe
const slot = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the simulated host answers every command.
  conn: {} as MurcottdHostTransport,
  host: getRemoteHostPlatform('linux-x64'),
  remoteHome: '/home/u',
  nodePath: '/usr/bin/node',
  userDataDir: '/home/u/.murcott-shell',
  bindHost: '127.0.0.1',
  port: 7777,
  sleep: async () => undefined
}

// The streak's time floor reads this clock; tests move it by hand, never by waiting.
let clockMs = 0
beforeEach(() => {
  clockMs = 0
  setMurcottdLaunchBlockClockForTests(() => clockMs)
})

afterEach(() => {
  setMurcottdLaunchBlockClockForTests(null)
  transport.host = null
  transport.launchBlocked = null
  // The streak is per process: clear every host these tests use.
  const root = murcottdActivationTransactionRoot(slot.host, slot.remoteHome)
  for (const conn of [slot.conn, wslConn('wsl:Ubuntu'), wslConn('wsl:Debian')]) {
    endMurcottdLaunchBlockStreak(murcottdLaunchBlockStreakKey(conn, root))
  }
})

function wslConn(id: string): MurcottdHostTransport {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recovery only names the target; the mocked exec answers.
  return {
    getTarget: () => ({ kind: 'wsl', id, distro: id.slice(4), label: id })
  } as unknown as MurcottdHostTransport
}

/** An update stopped the incumbent, then its desktop vanished: the fence is ownerless and OLD is dead. */
function interruptedHost(launchBlocked: string | null): FakeMurcottdHost {
  const host = FakeMurcottdHost.deployedOld()
  host.alive.clear()
  const recordBefore = withActivatedVersion(emptyMurcottdActivationRecord(), OLD, null, new Date(0))
  host.record = JSON.stringify(recordBefore)
  host.journal = serializeMurcottdActivationTransaction(
    withMurcottdActivationIncumbentStopped(
      createMurcottdActivationTransaction({
        transactionId: '7f1c2a7e-6c1b-4a8e-9f0e-0a1b2c3d4e5f',
        candidateVersion: NEW,
        recordBefore,
        snapshotDirName: 'pre-0.2.0+bb01-1000',
        now: new Date(1000)
      }),
      new Date(1000)
    )
  )
  host.fence = true
  transport.launchBlocked = launchBlocked
  transport.host = host
  return host
}

describe('recovery whose relaunch the slot guard refuses', () => {
  it('names the refusing check instead of an unverifiable retry, and finishes once it clears', async () => {
    const host = interruptedHost('F:REFUSED:11')
    const refused = await recoverInterruptedMurcottdActivation(slot)
    expect(refused).toMatchObject({ outcome: 'refused', code: 'murcottd_recovery_launch_blocked' })
    expect('reason' in refused ? refused.reason : '').toContain('launch check F:REFUSED:11')
    // Nothing was started, so the journal and an ownerless fence stay for the next connect.
    expect(host.journal).not.toBeNull()
    expect(host.alive.size).toBe(0)

    transport.launchBlocked = null
    await expect(recoverInterruptedMurcottdActivation(slot)).resolves.toMatchObject({
      outcome: 'recovered',
      resolution: 'restored-incumbent'
    })
    expect(host.journal).toBeNull()
    expect(host.alive).toEqual(new Set([OLD]))
  })

  // BAD_META passes by itself once murcottd.lock is old enough and its holder is dead.
  it.each([
    'M1',
    'M2',
    'M3',
    'P1',
    'S1',
    'F:UNKNOWN:11',
    'F:BUSY:11',
    'F:BAD_META:11',
    'U:UNKNOWN',
    'U:BUSY',
    'U:BAD_META:LOCK'
  ])(
    'keeps %s, which can clear by itself, a retried refusal that says to connect again',
    async (code) => {
      interruptedHost(code)
      const refused = await recoverInterruptedMurcottdActivation(slot)
      expect(refused).toMatchObject({ outcome: 'refused', code: 'murcottd_recovery_unverifiable' })
      const reason = 'reason' in refused ? refused.reason : ''
      expect(reason).toContain(`launch check ${code}`)
      expect(reason).toContain('connect again in a moment')
      expect(reason).toContain('If it keeps happening')
      expect(reason).not.toContain('wsl --terminate')
    }
  )

  it('surfaces self-clearing refusals on the same retained fence once 3 add up, and only a settled recovery resets the count', async () => {
    const named = { ...slot, conn: wslConn('wsl:Ubuntu') }
    // One host and one journal, retained by every refusal below: never rebuilt between attempts.
    const host = interruptedHost('M1')
    const attempt = async (blocked: string | null): Promise<string> => {
      transport.launchBlocked = blocked
      const result = await recoverInterruptedMurcottdActivation(named)
      return 'code' in result ? result.code : result.outcome
    }
    const retried = 'murcottd_recovery_unverifiable'
    const surfaced = 'murcottd_recovery_launch_blocked'
    expect(await attempt('M1')).toBe(retried)
    // A run that may still be working (pending) keeps the count.
    host.fenceFresh = true
    expect(await attempt('M1')).toBe('murcottd_recovery_transaction_still_fresh')
    host.fenceFresh = false
    // A generic unverifiable failure keeps it too.
    expect(await attempt('GENERIC')).toBe(retried)
    // Alternating codes still add up.
    expect(await attempt('M2')).toBe(retried)
    // Three or more, yet all within 35 s of the first: still retried.
    expect(await attempt('S1')).toBe(retried)
    clockMs += 35_000
    expect(await attempt('S1')).toBe(surfaced)
    transport.launchBlocked = 'M1'
    const last = await recoverInterruptedMurcottdActivation(named)
    const reason = 'reason' in last ? last.reason : ''
    expect(reason).toContain(
      'kept refusing for over 35 seconds (3 times or more) without a recovery in between'
    )
    expect(reason).toContain('wsl --shutdown')
    expect(host.journal).not.toBeNull()
    // Each host counts on its own.
    expect(
      await recoverInterruptedMurcottdActivation({ ...slot, conn: wslConn('wsl:Debian') }).then(
        (other) => ('code' in other ? other.code : other.outcome)
      )
    ).toBe(retried)
    // Once the launch is no longer refused, recovery settles and the count starts again.
    expect(await attempt(null)).toBe('recovered')
    expect(host.journal).toBeNull()
    const again = interruptedHost('M1')
    expect(again).not.toBe(host)
    expect(await attempt('M1')).toBe(retried)
    expect(await attempt('M2')).toBe(retried)
  })

  // A wake that saw only a LIVE PID proves no answer; the caller's own probe ends the streak.
  it('keeps counting across a wake that only found a live PID', async () => {
    const named = { ...slot, conn: wslConn('wsl:Ubuntu') }
    const attempt = async (): Promise<string> => {
      const result = await recoverInterruptedMurcottdActivation(named)
      return 'code' in result ? result.code : result.outcome
    }
    interruptedHost('M1')
    expect(await attempt()).toBe('murcottd_recovery_unverifiable')
    clockMs += 20_000
    expect(await attempt()).toBe('murcottd_recovery_unverifiable')
    const live = FakeMurcottdHost.deployedOld()
    live.record = JSON.stringify(
      withActivatedVersion(emptyMurcottdActivationRecord(), OLD, null, new Date(0))
    )
    transport.host = live
    transport.launchBlocked = null
    await expect(wakeStoppedManagedMurcottd(named)).resolves.toMatchObject({ outcome: 'serving' })
    interruptedHost('M1')
    clockMs += 20_000
    expect(await attempt()).toBe('murcottd_recovery_launch_blocked')
  })

  it('hands a lasting refusal met by a wake to its caller typed, so its ladder stops', async () => {
    interruptedHost('S2')
    const wake = await wakeStoppedManagedMurcottd({ ...slot, conn: wslConn('wsl:Ubuntu') })
    expect(wake.outcome).toBe('recovery-refused')
    const launchBlocked = wake.outcome === 'recovery-refused' ? wake.launchBlocked : undefined
    expect(launchBlocked).toMatchObject({ reason: 'S2', retry: false })
    expect(murcottdRecoveryRefusalError({ reason: 'x', launchBlocked })).toBe(launchBlocked)
    expect(murcottdRecoveryRefusalError({ reason: 'x' })).toEqual(new Error('x'))
  })

  // No branch of the guard passes these by itself (see murcottdLaunchBlockClearsItself).
  it.each([
    'P2',
    'S2',
    'U1',
    'U2',
    'U:REFUSED',
    'U:BAD_META',
    'F:MISSING_SOCK:11',
    'F:OTHER:11',
    'F:BAD_META:01',
    'F:BAD_META:10',
    'F:UNKNOWN:10',
    'F:BUSY:00'
  ])('surfaces %s with what to clear on the host', async (code) => {
    interruptedHost(code)
    const refused = await recoverInterruptedMurcottdActivation(slot)
    expect(refused).toMatchObject({ outcome: 'refused', code: 'murcottd_recovery_launch_blocked' })
    const reason = 'reason' in refused ? refused.reason : ''
    // Terminate keeps the WSL VM's boot, so the same check would refuse again.
    expect(reason).toContain('wsl --shutdown')
    expect(reason).not.toContain('wsl --terminate')
    // Callers rethrow the typed refusal, so their retry ladders stop on it instead of retrying.
    const launchBlocked = refused.outcome === 'refused' ? refused.launchBlocked : undefined
    expect(launchBlocked).toBeInstanceOf(MurcottdLaunchBlockedError)
    expect(launchBlocked).toMatchObject({ reason: code, retry: false, message: reason })
  })
})

function emittedLaunch(os: 'linux-x64' | 'darwin-arm64'): string {
  return murcottdLaunchCommand(getRemoteHostPlatform(os), {
    remoteInstallDir: '/home/u/.murcott-remote/murcottd-0.1.0+aa01',
    nodePath: '/usr/bin/node',
    fullVersion: '0.1.0+aa01',
    userDataDir: '/home/u/.murcott-shell',
    bindHost: '127.0.0.1',
    port: 7777,
    activationRoot: '/home/u/.murcott-remote/.murcottd-activation-transaction'
  })
}

/** Every argument the emitted launch passes to murcottd_guard_abort, with shell variables as `$v`. */
function abortLabels(command: string): string[] {
  return [...command.matchAll(/\bmurcottd_guard_abort(?!\(\))([^;&|}]*)/gu)].map((match) =>
    match[1].trim().replace(/\$[A-Za-z_][A-Za-z0-9_]*/gu, '$v')
  )
}

describe('the guard reason codes', () => {
  it('classes F:BAD_META:11 as self-clearing on Linux only, where the guard can pass it', () => {
    expect(murcottdLaunchBlockClearsItself('F:BAD_META:11', 'linux')).toBe(true)
    expect(murcottdLaunchBlockClearsItself('F:BAD_META:11', 'darwin')).toBe(false)
    // A busy or timed-out probe can answer CLEAN next, which passes only an owned data root.
    expect(murcottdLaunchBlockClearsItself('F:UNKNOWN:01')).toBe(true)
    expect(murcottdLaunchBlockClearsItself('F:BUSY:11', 'darwin')).toBe(true)
  })

  it('passes a known, non-empty label to every abort the launch can reach', () => {
    const labels = abortLabels(emittedLaunch('linux-x64'))
    expect(labels).not.toContain('')
    expect(new Set(labels)).toEqual(
      new Set([
        'M1',
        'M2',
        'M3',
        'P1',
        'P2',
        'S1',
        'S2',
        'U1',
        'U2',
        'U:REFUSED',
        'U:MISSING_SOCK',
        'U:BAD_META:LOCK',
        'U:BAD_META',
        '"F:$v:$v$v"',
        '"U:$v"'
      ])
    )
    expect(abortLabels(emittedLaunch('darwin-arm64'))).not.toContain('')
  })

  it('retries launch-lock waits and spells out every fixed label', () => {
    const fixed = abortLabels(emittedLaunch('linux-x64')).filter((label) =>
      /^[A-Z]\d$/u.test(label)
    )
    expect(fixed.filter((label) => label.startsWith('M'))).toEqual(
      expect.arrayContaining(['M1', 'M2', 'M3'])
    )
    for (const label of fixed) {
      expect(murcottdLaunchBlockClearsItself(label)).toBe(
        ['M1', 'M2', 'M3', 'P1', 'S1'].includes(label)
      )
      expect(describeMurcottdLaunchBlocked(label)).not.toContain('a launch check failed')
    }
    expect(murcottdLaunchBlockClearsItself('M9')).toBe(false)
    expect(murcottdLaunchBlockClearsItself('MUTEX')).toBe(false)
  })
})

describeOnPosix('the guard abort line', () => {
  it('carries a sanitized reason that recovery reads back', () => {
    const abort = posixSlotLaunchGuardCommands({
      host: getRemoteHostPlatform('linux-x64'),
      lockPath: '/x/launch.lock',
      pidFile: '/x/pid',
      readinessFile: '/x/ready',
      slotBootTag: 'tag',
      crossNsProbe: 'echo UNKNOWN',
      launcher: '',
      server: '',
      standalone: ''
    }).find((command) => command.includes('murcottd_guard_abort() {'))
    expect(abort).toBeDefined()
    const definition = /murcottd_guard_abort\(\) \{.*?exit 1; \};/u.exec(abort!)?.[0]
    expect(definition).toBeDefined()
    const run = spawnSync(
      '/bin/sh',
      ['-c', `${definition} murcottd_guard_abort 'F:BAD META;$y:11'`],
      {
        encoding: 'utf8'
      }
    )
    expect(run.status).toBe(1)
    const error = sshCommandExitError('launch', 1, run.stdout)
    expect(murcottdLaunchBlockedReason(error)).toBe('F:BAD_META__y:11')
    const long = spawnSync(
      '/bin/sh',
      ['-c', `${definition} murcottd_guard_abort F:${'X'.repeat(200)}`],
      {
        encoding: 'utf8'
      }
    )
    expect(murcottdLaunchBlockedReason(sshCommandExitError('launch', 1, long.stdout))).toBe(
      `F:${'X'.repeat(118)}`
    )
    expect(
      murcottdLaunchBlockedReason(
        sshCommandExitError('launch', 1, 'MURCOTTD_LAUNCH_SPAWNED\n1\nMURCOTTD_LAUNCH_BLOCKED\n')
      )
    ).toBeNull()
  })
})
