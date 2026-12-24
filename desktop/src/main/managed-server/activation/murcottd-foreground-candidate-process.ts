/** A foreground candidate leaves no slot PID file, so its journal entry names the exact process. Only that process is ever signaled. */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseLinuxStartTicks } from '../../agent-hooks/installation/locking/managed-hook-owner-identity'
import {
  isProcessAlive,
  readLinuxStat,
  readMacosProcessStartedAtMs
} from '../../daemon/endpoint/identity/daemon-process-inspection'
import {
  START_TIME_TOLERANCE_MS,
  startTimesWithinTolerance
} from '../../daemon/endpoint/identity/daemon-process-start-time'
import { MURCOTTD_LOCK_FILE_NAME } from '../../murcottd/instance-lock/murcottd-instance-lock'
import { parseMurcottdInstanceLockRecord } from '../../murcottd/instance-lock/murcottd-instance-lock-record'
import type { MurcottdRecordedIdentity } from '../../murcottd/instance-lock/murcottd-process-start-time'

export type MurcottdCandidateProcess = { pid: number } & Pick<
  MurcottdRecordedIdentity,
  'startedAtMs' | 'linuxStartTicks' | 'bootId'
>

/** Only `exited` proves the journaled process is gone; nothing else was signaled past its identity. */
export type MurcottdCandidateStop = 'exited' | 'not-this-process' | 'still-running' | 'unverifiable'

const EXIT_POLL_MS = 100
/** A killed process still needs a moment to leave the process table. */
const KILL_SETTLE_MS = 5_000

/** `stat` is read last, so the ticks are the freshest fact about whichever process holds the pid. */
async function readLinux(
  pid: number
): Promise<(MurcottdCandidateProcess & { zombie: boolean }) | null> {
  const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')).trim()
  const stat = await readLinuxStat(pid)
  const linuxStartTicks = stat.status === 'present' ? parseLinuxStartTicks(stat.value) : null
  if (stat.status !== 'present' || !linuxStartTicks || !bootId) {
    return null
  }
  // The state follows the last `)`: a command name may itself contain `) Z `.
  const zombie =
    stat.value.slice(stat.value.lastIndexOf(')') + 2, stat.value.lastIndexOf(')') + 3) === 'Z'
  return { pid, startedAtMs: null, linuxStartTicks, bootId, zombie }
}

/** Linux start ticks and boot id never drift; elsewhere the start time is all there is. Null when neither can be read. */
export async function readMurcottdCandidateProcess(
  pid: number
): Promise<MurcottdCandidateProcess | null> {
  if (process.platform !== 'linux') {
    const startedAtMs = await readMacosProcessStartedAtMs(pid)
    return startedAtMs === null ? null : { pid, startedAtMs }
  }
  const linux = await readLinux(pid)
  return (
    linux && {
      pid,
      startedAtMs: null,
      linuxStartTicks: linux.linuxStartTicks,
      bootId: linux.bootId
    }
  )
}

function sameProcess(
  now: Omit<MurcottdCandidateProcess, 'pid'>,
  candidate: MurcottdCandidateProcess
): boolean {
  return candidate.linuxStartTicks
    ? now.linuxStartTicks === candidate.linuxStartTicks && now.bootId === candidate.bootId
    : now.startedAtMs !== null &&
        candidate.startedAtMs !== null &&
        startTimesWithinTolerance(now.startedAtMs, candidate.startedAtMs, START_TIME_TOLERANCE_MS)
}

/**
 * An uncommitted candidate leaves its instance lock behind when it ends, and every later owner
 * replaces or removes that record. The lock still naming the candidate therefore proves nobody
 * else has owned the profile since; an absent or different record proves nothing.
 */
export async function murcottdCandidateWasLastOwner(
  dataRoot: string,
  candidate: MurcottdCandidateProcess
): Promise<boolean> {
  const lock = parseMurcottdInstanceLockRecord(
    await readFile(join(dataRoot, MURCOTTD_LOCK_FILE_NAME), 'utf8').catch(() => '')
  )
  return lock !== null && lock.pid === candidate.pid && sameProcess(lock, candidate)
}

async function probe(
  candidate: MurcottdCandidateProcess
): Promise<'gone' | 'same' | 'other' | 'unknown'> {
  if (!isProcessAlive(candidate.pid)) {
    return 'gone'
  }
  const linux = process.platform === 'linux' ? await readLinux(candidate.pid) : null
  const now =
    linux ??
    (process.platform === 'linux' ? null : await readMurcottdCandidateProcess(candidate.pid))
  if (!now) {
    return isProcessAlive(candidate.pid) ? 'unknown' : 'gone'
  }
  const same = sameProcess(now, candidate)
  // A zombie holds no file or lock; only its parent's wait is outstanding.
  return same ? (linux?.zombie ? 'gone' : 'same') : 'other'
}

export async function stopRecordedMurcottdCandidate(
  candidate: MurcottdCandidateProcess,
  killAfterMs: number
): Promise<MurcottdCandidateStop> {
  const signal = (name: NodeJS.Signals): void => {
    try {
      process.kill(candidate.pid, name)
    } catch {
      // Gone between the check and the signal.
    }
  }
  const killAt = Date.now() + killAfterMs
  let signaled: NodeJS.Signals | null = null
  // Identity is rechecked every round so a pid reused mid-wait is never signaled.
  for (;;) {
    const state = await probe(candidate)
    if (state === 'gone' || (state === 'other' && signaled)) {
      return 'exited'
    }
    if (state !== 'same') {
      return state === 'other' ? 'not-this-process' : 'unverifiable'
    }
    if (!signaled) {
      signal((signaled = 'SIGTERM'))
    } else if (signaled === 'SIGTERM' && Date.now() >= killAt) {
      signal((signaled = 'SIGKILL'))
    } else if (signaled === 'SIGKILL' && Date.now() >= killAt + KILL_SETTLE_MS) {
      return 'still-running'
    }
    await delay(EXIT_POLL_MS)
  }
}
