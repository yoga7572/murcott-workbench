import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { setupFailure } from '../../ssh/host-server/ssh-host-server-setup-failure'
import { sshHostServerSetupRemedy } from '../../../shared/remote-runtime/ssh/ssh-host-server-setup-remedy'
import {
  heldDataRootOwnerFromMurcottdLog,
  MURCOTTD_STARTUP_FAILURE_PREFIX
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-startup-failure'
import {
  acquireMurcottdInstanceLock,
  MURCOTTD_LOCK_FILE_NAME
} from '../../murcottd/instance-lock/murcottd-instance-lock'
import { MurcottdInstanceLockError } from '../../murcottd/instance-lock/murcottd-data-root-privacy'
import type { MurcottdHostTransport } from '../install/murcottd-host-transport'
import type * as RuntimeControl from '../install/murcottd-remote-runtime-control'
import type * as LogTail from '../install/murcottd-remote-log-tail'
import {
  buildPosixOwnerAdmissionProbeScript,
  parseInitialMurcottdActivationAdmission
} from './murcottd-initial-activation-admission'
import {
  ensureMurcottdSlotServing,
  launchMurcottdSlot,
  type MurcottdSlotOptions
} from './murcottd-recovery-slot'

// Host answers in order: slot liveness before the launch, then the data-root owner probe after it failed.
const host = vi.hoisted((): { exec: string[]; log: string } => ({ exec: [], log: '' }))
vi.mock('../install/murcottd-remote-runtime-control', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeControl>()),
  execMurcottdRemote: async () => host.exec.shift() ?? 'UNKNOWN',
  // The launched murcottd exits before readiness, as one refused the instance lock does.
  launchMurcottdAndAwaitReadiness: async () => ({ state: 'pending' })
}))
vi.mock('../install/murcottd-remote-log-tail', async (importOriginal) => {
  const actual = await importOriginal<typeof LogTail>()
  // The real parser applies the same bounds and redaction as a host read.
  const withMurcottdLogTail: typeof actual.withMurcottdLogTail = async (target, _dir, message) =>
    `${message}\nLast lines of murcottd.log:\n${actual.parseMurcottdLogTail(target.host, host.log)}`
  return { ...actual, withMurcottdLogTail }
})

const options: MurcottdSlotOptions = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked runtime control answers every host command this test reaches.
  conn: {} as MurcottdHostTransport,
  host: getRemoteHostPlatform('linux-x64'),
  remoteHome: '/home/u',
  nodePath: 'node',
  userDataDir: '/home/u/.murcott-shell',
  bindHost: '127.0.0.1',
  port: 6768
}
const identity = {
  version: '0.1.0+a67f',
  remoteDir: '/home/u/.murcott-remote/murcottd',
  buildHash: 'h'
}

let dataRoot = ''

/** What murcottd's failStartup writes to murcottd.log when acquiring the data root's lock is refused. */
function refusedStartupFailure(): string {
  try {
    acquireMurcottdInstanceLock(dataRoot)
    throw new Error('expected the acquire to be refused')
  } catch (error) {
    return format(MURCOTTD_STARTUP_FAILURE_PREFIX, error)
  }
}

function heldLockStartupFailure(): string {
  const lock = acquireMurcottdInstanceLock(dataRoot)
  try {
    return refusedStartupFailure()
  } finally {
    lock.release()
  }
}

async function failedStart(): Promise<unknown> {
  return await ensureMurcottdSlotServing(options, identity).then(
    () => {
      throw new Error('expected the start to fail')
    },
    (error: unknown) => error
  )
}

describe('ensureMurcottdSlotServing', () => {
  let heldStartedAt = ''

  beforeEach(() => {
    dataRoot = mkdtempSync(join(tmpdir(), 'murcottd-recovery-slot-'))
    host.log = heldLockStartupFailure()
    heldStartedAt = heldDataRootOwnerFromMurcottdLog(host.log)?.startedAt ?? ''
    host.exec = ['DEAD', `LIVE ${MURCOTTD_LOCK_FILE_NAME} ${process.pid} ${heldStartedAt}`]
  })
  afterEach(() => rmSync(dataRoot, { recursive: true, force: true }))

  it('tells the user to stop the murcottd that holds the data root', async () => {
    const failure = setupFailure(await failedStart())
    expect(failure.detail).toContain(`(pid ${process.pid},`)
    expect(sshHostServerSetupRemedy(failure.code)).toBe('stop-unmanaged-runtime')
  })

  it('does not misattribute a recycled PID whose start timestamp differs from the logged refusal', async () => {
    host.exec = ['DEAD', `LIVE ${MURCOTTD_LOCK_FILE_NAME} ${process.pid} 2099-01-01T00:00:00.000Z`]
    expect(setupFailure(await failedStart()).code).toBeUndefined()
  })

  it('does not misattribute a live PID without start timestamp when the logged refusal recorded one', async () => {
    host.exec = ['DEAD', `LIVE ${MURCOTTD_LOCK_FILE_NAME} ${process.pid}`]
    expect(setupFailure(await failedStart()).code).toBeUndefined()
  })

  it('applies held-data-root attribution to direct launchMurcottdSlot rollback callers', async () => {
    host.exec = [`LIVE ${MURCOTTD_LOCK_FILE_NAME} ${process.pid} ${heldStartedAt}`]
    const error = await launchMurcottdSlot(options, identity).then(
      () => {
        throw new Error('expected launchMurcottdSlot to fail')
      },
      (err: unknown) => err
    )
    expect(sshHostServerSetupRemedy(setupFailure(error).code)).toBe('stop-unmanaged-runtime')
  })

  it('parses optional liveStartedAt from owner admission output', () => {
    expect(
      parseInitialMurcottdActivationAdmission(
        `LIVE ${MURCOTTD_LOCK_FILE_NAME} 1234 2026-12-06T10:00:00.000Z`
      )
    ).toMatchObject({
      decision: 'defer',
      code: 'murcottd_initial_runtime_live',
      livePid: '1234',
      liveStartedAt: '2026-12-06T10:00:00.000Z'
    })
  })

  it.each(['CLEAR', `LIVE ${MURCOTTD_LOCK_FILE_NAME} 4242`])(
    'keeps a plain retry when the refused owner no longer holds the data root (%s)',
    async (owner) => {
      host.exec = ['DEAD', owner]
      expect(setupFailure(await failedStart()).code).toBeUndefined()
    }
  )

  it('keeps a plain retry when murcottd refused a lock that is still being written', async () => {
    writeFileSync(join(dataRoot, MURCOTTD_LOCK_FILE_NAME), '{')
    host.log = refusedStartupFailure()
    expect(host.log).toContain("code: 'murcottd_instance_lock_held'")
    expect(setupFailure(await failedStart()).code).toBeUndefined()
  })

  it('keeps a plain retry when a later startup failure follows the refusal', async () => {
    host.log += `\n${format(MURCOTTD_STARTUP_FAILURE_PREFIX, new Error('EADDRINUSE'))}`
    expect(setupFailure(await failedStart()).code).toBeUndefined()
  })

  it('keeps a plain retry when murcottd could not judge a holder on another machine', async () => {
    host.log = format(
      MURCOTTD_STARTUP_FAILURE_PREFIX,
      new MurcottdInstanceLockError('murcottd_instance_lock_holder_unverifiable', 'held on login1')
    )
    expect(setupFailure(await failedStart()).code).toBeUndefined()
  })

  it('defers foreign-machine bootId records as unverifiable instead of treating them as CLEAR', () => {
    const hostMachineId = 'a'.repeat(32)
    const foreignMachineId = 'b'.repeat(32)
    const machineIdPath = join(dataRoot, 'machine-id')
    const bootIdPath = join(dataRoot, 'boot-id')
    const lockPath = join(dataRoot, MURCOTTD_LOCK_FILE_NAME)
    writeFileSync(machineIdPath, `${hostMachineId}\n`)
    writeFileSync(bootIdPath, 'boot-host-2\n')

    const runProbe = (): ReturnType<typeof parseInitialMurcottdActivationAdmission> => {
      const script = buildPosixOwnerAdmissionProbeScript({ machineIdPath, bootIdPath })
      const result = spawnSync(
        process.execPath,
        ['-e', script, JSON.stringify([{ name: MURCOTTD_LOCK_FILE_NAME, path: lockPath }])],
        { encoding: 'utf8', timeout: 10_000 }
      )
      expect(result.status).toBe(0)
      return parseInitialMurcottdActivationAdmission(result.stdout)
    }

    // Foreign machine with a different bootId must NEVER be treated as CLEAR.
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        machineIdentity: foreignMachineId,
        bootId: 'boot-foreign-1',
        acquiredAt: '2026-12-06T10:00:00.000Z'
      })
    )
    expect(runProbe()).toMatchObject({
      decision: 'defer',
      code: 'murcottd_initial_runtime_unverifiable'
    })

    // Unknown machineIdentity with a different bootId and live PID must remain LIVE, not CLEAR.
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        bootId: 'boot-other-1',
        acquiredAt: '2026-12-06T10:00:00.000Z'
      })
    )
    expect(runProbe()).toMatchObject({
      decision: 'defer',
      code: 'murcottd_initial_runtime_live',
      livePid: String(process.pid),
      liveStartedAt: '2026-12-06T10:00:00.000Z'
    })

    // Same machine with a different bootId proves the previous-boot holder exited.
    writeFileSync(
      lockPath,
      JSON.stringify({
        pid: process.pid,
        machineIdentity: hostMachineId,
        bootId: 'boot-host-1',
        acquiredAt: '2026-12-06T10:00:00.000Z'
      })
    )
    expect(runProbe()).toEqual({ decision: 'proceed' })
  })
})
