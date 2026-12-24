/** Adopt serving unrecorded murcottd under the activation fence only when lock, readiness and installed build identify the same process. Never kill it without census; launching another loses the instance lock. Normal update admission handles version changes. */
import { MURCOTTD_LOCK_FILE_NAME } from '../../murcottd/instance-lock/murcottd-instance-lock'
import {
  parseMurcottdInstanceLockRecord,
  type MurcottdLockRecord
} from '../../murcottd/instance-lock/murcottd-instance-lock-record'
import { compareMurcottdProcessIdentity } from '../../murcottd/instance-lock/murcottd-process-start-time'
import type { MurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record'
import {
  readMurcottdActivationRecord,
  writeMurcottdActivationRecord
} from '../../managed-server/activation/murcottd-activation-record-store'
import { evaluateMurcottdActivation } from '../../managed-server/activation/murcottd-activation-gate'
import { withMurcottdActivationLock } from '../../managed-server/activation/murcottd-activation-lock'
import { sameMurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-transaction'
import { readMurcottdActivationTransaction } from '../../managed-server/activation/murcottd-activation-transaction-store'
import { readRemoteMurcottdManagedStopTarget } from '../../managed-server/lifecycle/murcottd-managed-remote-stop'
import {
  murcottdSlotDir,
  resolveMurcottdSlotIdentity,
  type MurcottdSlotOptions
} from '../../managed-server/activation/murcottd-recovery-slot'
import { MURCOTTD_PID_FILENAME } from '../../managed-server/install/murcottd-remote-host-support'
import {
  parseMurcottdReadinessWaitOutput,
  readMurcottdReadinessNowCommand
} from '../../managed-server/install/murcottd-remote-readiness-wait'
import { readBoundedMurcottdRemoteRecord } from '../../managed-server/install/murcottd-remote-record-file'
import { execMurcottdRemote } from '../../managed-server/install/murcottd-remote-runtime-control'
import {
  MURCOTTD_INSTALL_MODEL,
  remoteInstallDirName,
  remoteInstallVersionDirRegex
} from '../../managed-server/install/remote-install-model'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import {
  readWslGuestIdentity,
  wslGuestMurcottdIncarnation,
  type WslGuestIdentity
} from '../execution/wsl-guest-process-identity'
import type { WslMurcottdInstanceLockRead } from './wsl-murcottd-connect-state-snapshot'

const LOCK_RECORD_MAX_BYTES = 64 * 1024
const UNRECORDED_MURCOTTD_CODE = 'wsl_murcottd_unrecorded_instance_unverifiable'

export type WslMurcottdAdoption =
  | { outcome: 'none' }
  | { outcome: 'adopted'; version: string; pid: number; record: MurcottdActivationRecord }

export class WslMurcottdUnrecordedInstanceError extends Error {
  readonly code = UNRECORDED_MURCOTTD_CODE
  constructor(message: string) {
    super(message)
    this.name = 'WslMurcottdUnrecordedInstanceError'
  }
}

type LockHolder = { pid: number; version: string }

async function readLiveLockHolder(
  slot: MurcottdSlotOptions,
  preRead?: WslMurcottdInstanceLockRead
): Promise<LockHolder | null> {
  const lockPath = joinRemotePath(slot.host, slot.userDataDir, MURCOTTD_LOCK_FILE_NAME)
  const read =
    preRead ?? (await readBoundedMurcottdRemoteRecord(slot, lockPath, LOCK_RECORD_MAX_BYTES))
  const lock = read.state === 'present' ? parseMurcottdInstanceLockRecord(read.raw) : null
  // Desktop-role or malformed locks identify no murcottd to adopt.
  if (!lock || lock.role === 'desktop') {
    return null
  }
  // Adopt only proven-live holders; otherwise let the host's instance lock arbitrate launch.
  // The snapshot's identity counts only if it was read for this same pid.
  const known =
    preRead?.state === 'present' && preRead.holder?.pid === lock.pid ? preRead.holder.guest : null
  return (await lockHolderLiveness(slot, lock, known)) === 'live'
    ? { pid: lock.pid, version: lock.version }
    : null
}

type LockHolderLiveness = 'live' | 'unverifiable' | 'exited'

/** A PID is no identity after a distro restart reuses it: the lock's boot id and start ticks are. */
async function lockHolderLiveness(
  slot: MurcottdSlotOptions,
  lock: MurcottdLockRecord,
  known: WslGuestIdentity | null = null
): Promise<LockHolderLiveness> {
  const guest = known ?? (await readWslGuestIdentity(slot.conn, lock.pid))
  if (!guest) {
    return 'unverifiable'
  }
  const incarnation = wslGuestMurcottdIncarnation(guest)
  // The guest answered, and no process has that PID.
  if (!incarnation) {
    return 'exited'
  }
  // Compare boot IDs case-insensitively because readers normalize them.
  const recorded = lock.bootId ? { ...lock, bootId: lock.bootId.toLowerCase() } : lock
  const verdict = compareMurcottdProcessIdentity(lock.pid, recorded, {
    incarnation: () => incarnation,
    // Ignore wall-clock starts: guest clocks jump after host sleep.
    startedAtMs: () => null,
    platform: 'linux'
  })
  return verdict === 'matches' ? 'live' : verdict === 'differs' ? 'exited' : 'unverifiable'
}

async function readSlotPid(slot: MurcottdSlotOptions, version: string): Promise<number | null> {
  const pidFile = joinRemotePath(slot.host, murcottdSlotDir(slot, version), MURCOTTD_PID_FILENAME)
  const raw = await execMurcottdRemote(slot, `cat ${quotePosixShell(pidFile)} 2>/dev/null || true`)
  const pid = Number.parseInt(raw.trim(), 10)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

/** The holder's slot must publish readiness for this pid, from the build installed there. */
async function proveHolderServesItsSlot(
  slot: MurcottdSlotOptions,
  holder: LockHolder
): Promise<void> {
  const label = `An murcottd (pid ${holder.pid}, ${holder.version}) is running in this distro but is not the recorded one`
  const dirName = remoteInstallDirName(MURCOTTD_INSTALL_MODEL, holder.version)
  if (!remoteInstallVersionDirRegex(MURCOTTD_INSTALL_MODEL).test(dirName)) {
    throw new WslMurcottdUnrecordedInstanceError(`${label}, and its version is not a slot name.`)
  }
  const target = await readRemoteMurcottdManagedStopTarget(slot, holder.version)
  if (target.state !== 'ready' || target.context.instance.pid !== holder.pid) {
    throw new WslMurcottdUnrecordedInstanceError(
      `${label}, and it cannot be identified: ${target.state === 'refused' ? target.reason : 'its readiness names another process.'}`
    )
  }
  const identity = await resolveMurcottdSlotIdentity(slot, holder.version)
  const readiness = parseMurcottdReadinessWaitOutput(
    slot.host,
    await execMurcottdRemote(slot, readMurcottdReadinessNowCommand(slot.host, identity.remoteDir))
  )
  const verdict = evaluateMurcottdActivation(
    readiness.state === 'ready' ? readiness.readiness : null,
    {
      buildHash: identity.buildHash,
      fullVersion: identity.version
    }
  )
  if (verdict.decision === 'reject') {
    throw new WslMurcottdUnrecordedInstanceError(`${label}, and ${verdict.reason}`)
  }
}

function adoptedRecord(
  record: MurcottdActivationRecord,
  version: string,
  now: Date
): MurcottdActivationRecord {
  if (record.active === version) {
    return record
  }
  const { activeAppVersion, previousAppVersion: _previousAppVersion, ...rest } = record
  return {
    ...rest,
    active: version,
    previous: record.active ?? record.previous,
    ...(record.active && activeAppVersion ? { previousAppVersion: activeAppVersion } : {}),
    activatedAt: now.toISOString(),
    // Prelaunch snapshot belongs to another activation; rollback must not restore it.
    snapshot: null
  }
}

/** Adopt lock owners missing from record/pid file only with proof; otherwise refuse rather than launch into an occupied instance lock. */
export async function adoptUnrecordedWslMurcottd(
  slot: MurcottdSlotOptions,
  record: MurcottdActivationRecord,
  now: () => Date = () => new Date(),
  /** This connect's snapshot of the lock; the fenced re-check below always reads the host. */
  preReadLock?: WslMurcottdInstanceLockRead
): Promise<WslMurcottdAdoption> {
  const holder = await readLiveLockHolder(slot, preReadLock)
  if (!holder) {
    return { outcome: 'none' }
  }
  if (
    record.active === holder.version &&
    (await readSlotPid(slot, holder.version)) === holder.pid
  ) {
    return { outcome: 'none' }
  }
  await proveHolderServesItsSlot(slot, holder)
  return withMurcottdActivationLock(
    slot,
    async () => {
      const current = await readMurcottdActivationRecord(slot)
      if (!sameMurcottdActivationRecord(current, record)) {
        throw new WslMurcottdUnrecordedInstanceError(
          'The activation record changed while an unrecorded murcottd was being adopted. Retry.'
        )
      }
      if (await readMurcottdActivationTransaction(slot)) {
        throw new WslMurcottdUnrecordedInstanceError(
          'An interrupted activation is pending, so an unrecorded murcottd cannot be adopted yet.'
        )
      }
      const again = await readLiveLockHolder(slot)
      if (again?.pid !== holder.pid || again.version !== holder.version) {
        throw new WslMurcottdUnrecordedInstanceError(
          'The unrecorded murcottd changed while it was being adopted. Retry.'
        )
      }
      const pidFile = joinRemotePath(
        slot.host,
        murcottdSlotDir(slot, holder.version),
        MURCOTTD_PID_FILENAME
      )
      await execMurcottdRemote(
        slot,
        `(umask 077 && printf '%s\\n' ${String(holder.pid)} > ${quotePosixShell(pidFile)})`
      )
      const next = adoptedRecord(current, holder.version, now())
      if (next !== current) {
        await writeMurcottdActivationRecord(slot, next)
      }
      return {
        outcome: 'adopted' as const,
        version: holder.version,
        pid: holder.pid,
        record: next
      }
    },
    () => {
      throw new WslMurcottdUnrecordedInstanceError(
        'Another Murcott is changing this distro’s server, so an unrecorded murcottd cannot be adopted now.'
      )
    }
  )
}
