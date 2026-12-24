import { EXIT_SETTLE_MS } from './wsl-murcottd-liveness-evidence'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { SystemPowerLifecycleListener } from '../../power/system-power-lifecycle'
import type { WslRunningDistrosRead } from '../discovery/wsl-background-distro-gate'
import type { WslGuestIdentity } from '../execution/wsl-guest-process-identity'
import type { WslMurcottdConnection } from './wsl-murcottd-connection-types'
import type { WslMurcottdConnectionManager } from './wsl-murcottd-connection'
import type { WslMurcottdConnectionStatus } from './wsl-murcottd-connection-status'
import type { WslLivenessEvidence, WslLivenessTrigger } from './wsl-murcottd-liveness-verdict'
import { WslMurcottdReconnectBackoff } from './wsl-murcottd-reconnect-backoff'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslMurcottdWatch } from './wsl-murcottd-watch'
import {
  murcottdLaunchBlockClearsItself,
  murcottdLaunchBlockedCause
} from '../../managed-server/activation/murcottd-launch-blocked'

/** A ready connection with a held watch re-reads only the running list this often. */
export const WSL_MURCOTTD_HEARTBEAT_MS = 120_000

export type WslMurcottdTimer = { cancel(): void }

export type WslMurcottdLivenessDependencies = {
  manager: Pick<
    WslMurcottdConnectionManager,
    'ensure' | 'get' | 'publish' | 'close' | 'retireListener'
  >
  /**
   * A settled read for `distro`: never a list probed while it may still be stopping (E9). With
   * `exitedAt`, also only a probe started once that exit's settle window has passed.
   */
  readRunning: (target: {
    distro: string
    exitedAt?: number | null
    /** Only a probe started at or after this instant (monotonic) may answer; a cached list won't. */
    probedAfter?: number
    /** What asked. A routine heartbeat may take recent proof the distro runs instead of a fresh list. */
    trigger?: Trigger
    /** A held watch proves murcottd, so a stop since the last list would have fired it. */
    watchProving?: boolean
  }) => Promise<WslRunningDistrosRead>
  readIdentity: (distro: string, murcottdPid: number | null) => Promise<WslGuestIdentity | null>
  openWatch: (connection: WslMurcottdConnection) => Promise<WslMurcottdWatch>
  collectCensus: (connection: WslMurcottdConnection) => Promise<MurcottdTerminalCensus>
  /** The distro's murcottd closed its sockets saying it stopped idle (#46567). */
  wasIdleStopped?: (distro: string) => boolean
  /** A WSL project or terminal the user can see is open on this distro. */
  hasUserVisibleWork: (distro: string) => boolean | Promise<boolean>
  /** E9: recovery reconnects only into a distro confirmed running right before it spawns. */
  requireRunning?: (distro: string) => Promise<boolean>
  /** Throws when a background sequence on `distro` heard, or now proves, a stop (recovery's arm). */
  assertStillRunning?: (distro: string) => Promise<void>
  deferUntilRunning: (distro: string, key: string, task: () => unknown) => (() => void) | void
  /** C3's `ensureHeld`; called only while the distro is confirmed running, so it never boots. */
  ensureHolder?: (distro: string) => Promise<unknown>
  subscribePower?: (listener: SystemPowerLifecycleListener) => () => void
  monotonicNow?: () => number
  schedule?: (delayMs: number, task: () => void) => WslMurcottdTimer
  random?: () => number
  heartbeatMs?: number
}

export type Trigger = WslLivenessTrigger | 'heartbeat'

export type Supervised = {
  distro: string
  key: string
  generation: number
  expected: WslLivenessEvidence['expected']
  watch: WslMurcottdWatch | null
  timer: WslMurcottdTimer | null
  /** Ends a recovery's backoff wait early once the distro stops being supervised. */
  wakeWait: (() => void) | null
  backoff: WslMurcottdReconnectBackoff
  verifyStreak: number
  busy: boolean
  pending: Trigger | null
  state: WslMurcottdConnectionStatus['state'] | null
  lastBeatMs: number
  /** When a watch or holder last exited; a running list read soon after may still be stale. */
  lastExitMs: number | null
  /** Withdraws the stop's wait for a running distro, so a stopped or removed host stops asking. */
  cancelDeferral: (() => void) | null
  /** A launch check that can never clear by itself: no background launch until the user or a state change. */
  launchRefusal: Error | null
}

/** The distro's supervised entry, created on first use. */
export function supervisedEntryFor(
  supervised: Map<string, Supervised>,
  distro: string,
  nowMs: number,
  random?: () => number
): Supervised {
  const key = wslDistroHolderKey(distro)
  const existing = supervised.get(key)
  if (existing) {
    return existing
  }
  const entry = newSupervised(distro, key, nowMs, new WslMurcottdReconnectBackoff(random))
  supervised.set(key, entry)
  return entry
}

function newSupervised(
  distro: string,
  key: string,
  nowMs: number,
  backoff: WslMurcottdReconnectBackoff
): Supervised {
  return {
    distro: distro.trim(),
    key,
    generation: 0,
    expected: { distroInstance: null, murcottd: null },
    watch: null,
    timer: null,
    wakeWait: null,
    backoff,
    verifyStreak: 0,
    busy: false,
    pending: null,
    state: null,
    lastBeatMs: nowMs,
    lastExitMs: null,
    cancelDeferral: null,
    launchRefusal: null
  }
}

/** Background work never relaunches past a held refusal; any user connect (no-boot too) retries it. */
export function admitSupervisedConnect(entry: Supervised, background: boolean): void {
  if (background && entry.launchRefusal) {
    throw entry.launchRefusal
  }
  entry.launchRefusal = null
}

/**
 * Holds a refusal whose check can never clear by itself (S2, P2…), as the error the connect met (an
 * update's deferral keeps its Update/Force hints); the next allowed relaunch starts a fresh ladder.
 * A self-clearing check past its retry cap ends only its own ladder, as before.
 */
export function noteSupervisedLaunchRefusal(
  entry: Supervised,
  error: unknown,
  generation: number
): void {
  const blocked = murcottdLaunchBlockedCause(error)
  if (
    entry.generation === generation &&
    error instanceof Error &&
    blocked &&
    !blocked.retry &&
    !murcottdLaunchBlockClearsItself(blocked.reason)
  ) {
    // Only when the hold starts: a ladder still running must keep counting toward its give-up.
    if (!entry.launchRefusal) {
      entry.backoff.reset()
    }
    entry.launchRefusal = error
  }
}

/**
 * Our own murcottd serves (its process identity matched, not just its port): a held refusal no longer
 * describes the host. S2's other-uid server answers the slot's port, so a port alone proves nothing.
 */
export function forgetRefusalOnceMurcottdProven(entry: Supervised): void {
  if (entry.expected.murcottd !== null) {
    entry.launchRefusal = null
  }
}

/** Cancels the entry's timer, wake wait and running deferral, and closes its watch. */
export function disarmSupervised(entry: Supervised): void {
  entry.timer?.cancel()
  entry.timer = null
  entry.wakeWait?.()
  entry.wakeWait = null
  entry.watch?.close()
  entry.watch = null
  entry.cancelDeferral?.()
  entry.cancelDeferral = null
}

/** An idle stop waits only for the user; any other stop also for a running distro (#46567). */
export function deferSupervisedUntilRunning(
  entry: Supervised,
  deps: Pick<WslMurcottdLivenessDependencies, 'wasIdleStopped' | 'deferUntilRunning'>,
  verify: () => unknown
): void {
  entry.cancelDeferral = deps.wasIdleStopped?.(entry.distro)
    ? null
    : (deps.deferUntilRunning(entry.distro, `wsl-murcottd-liveness:${entry.key}`, verify) ?? null)
}

/**
 * A confirmed stop: publish it once (holder and watch exit together), retire the listener, and
 * stay down, even with visible work, until the user or a running distro (E9).
 */
export async function retireStoppedSupervised(
  entry: Supervised,
  deps: Pick<WslMurcottdLivenessDependencies, 'manager' | 'wasIdleStopped' | 'deferUntilRunning'>,
  publish: (status: WslMurcottdConnectionStatus) => void,
  verify: () => unknown
): Promise<void> {
  disarmSupervised(entry)
  entry.launchRefusal = null
  if (entry.state !== 'distro-stopped') {
    publish({ state: 'distro-stopped', terminals: 'exited', recovering: false })
  }
  // Read before the retire: a connect starting during it must make the deferred verify a no-op.
  const { generation } = entry
  await deps.manager.retireListener(entry.distro)
  deferSupervisedUntilRunning(entry, deps, () => entry.generation === generation && verify())
}

// Covers the exit settle and the re-read after it, with room for a slow running-list read.
const EXIT_VERDICT_WINDOW_MS = EXIT_SETTLE_MS * 10

/**
 * A verdict is in progress, or the watch or holder just exited: a stopping distro can still be
 * listed as running, so a reconnect now could boot it again.
 */
export function isSupervisedSettling(entry: Supervised | undefined, nowMs: number): boolean {
  if (!entry) {
    return false
  }
  return (
    entry.busy ||
    entry.pending !== null ||
    (entry.lastExitMs !== null && nowMs - entry.lastExitMs < EXIT_VERDICT_WINDOW_MS)
  )
}

/** Any watch or holder exit, a clean one (code 0 from `wsl --shutdown`) included. */
export function isWatchOrHolderExit(trigger: Trigger): boolean {
  return trigger !== 'heartbeat' && trigger.source !== 'verify'
}

export function noteSupervisedExit(entry: Supervised, trigger: Trigger, nowMs: number): void {
  if (isWatchOrHolderExit(trigger)) {
    entry.lastExitMs = nowMs
    // An exit during a recovery backoff ends that recovery, so the exit re-reads the list now.
    if (entry.busy && entry.wakeWait) {
      entry.generation += 1
      entry.wakeWait()
    }
  }
}
