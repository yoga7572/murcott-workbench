/** WSL hosts whose murcottd said it stopped idle (#46567): held down until a user's wake. */
import { clearRuntimeEnvironmentContactLoss } from '../../ipc/runtime-environments/status/runtime-environment-contact-loss'
import type { WslMurcottdConnectionStatus } from '../murcottd/wsl-murcottd-connection-status'
import type { WslMurcottdConnection } from '../murcottd/wsl-murcottd-connection-types'
import { defaultWslMurcottdEnvironmentId } from '../murcottd/wsl-murcottd-environment-id'

// murcottd arms its 15 s shutdown deadline before it sends the idle-stop close, so the old process
// is gone at most this long after that close; a wake waits out only what is left of it.
const OLD_MURCOTTD_EXIT_WAIT_MS = 16_000

type IdleStop = {
  /** Monotonic: the first close of this stop fixes it, so a late wake waits only the remainder. */
  exitDeadline: number
  /** Resolves once liveness saw the stopped murcottd exit, so a wake cannot reach the dying one. */
  exited: PromiseWithResolvers<void>
  /** The one wake in flight, which every later user call joins. */
  waking: Promise<void> | null
}

const idleStopped = new Map<string, IdleStop>()
const clearedListeners = new Set<(environmentId: string) => void>()

/** The host's own close said idle stop; that close was an answer, so it is no lost contact. */
export function noteWslHostIdleStop(environmentId: string): void {
  if (!idleStopped.has(environmentId)) {
    idleStopped.set(environmentId, {
      exitDeadline: performance.now() + OLD_MURCOTTD_EXIT_WAIT_MS,
      exited: Promise.withResolvers<void>(),
      waking: null
    })
  }
  clearRuntimeEnvironmentContactLoss(environmentId)
}

/** True from the idle-stop close until a woken server is ready, waking included. */
export function isWslHostIdleStopped(environmentId: string): boolean {
  return idleStopped.has(environmentId)
}

/** Hears every end of a hold, so held control sockets reopen and replay their streams. */
export function onWslHostIdleStopCleared(listener: (environmentId: string) => void): () => void {
  clearedListeners.add(listener)
  return () => clearedListeners.delete(listener)
}

function clearWslHostIdleStop(environmentId: string): void {
  if (idleStopped.delete(environmentId)) {
    for (const listener of clearedListeners) {
      listener(environmentId)
    }
  }
}

/** Every connect to an idle-stopped host (a wake, Start, a due automation) first lets the old
 *  murcottd finish exiting, or it would reach the fenced one. */
export async function waitForIdleStoppedMurcottdExit(environmentId: string): Promise<void> {
  const stop = idleStopped.get(environmentId)
  if (!stop) {
    return
  }
  const remainingMs = stop.exitDeadline - performance.now()
  if (remainingMs <= 0) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, remainingMs)
  })
  await Promise.race([stop.exited.promise, waited])
  clearTimeout(timer)
}

/** Single-flight: the first user call boots it; later calls join that wake. */
export function wakeWslHostAfterIdleStop(
  environmentId: string,
  connect: () => Promise<void>
): Promise<void> {
  const stop = idleStopped.get(environmentId)
  if (!stop) {
    return connect()
  }
  stop.waking ??= connect()
    .then(() => clearWslHostIdleStop(environmentId))
    .finally(() => {
      stop.waking = null
    })
  return stop.waking
}

/** The wake already in flight, which a call that is neither a wake nor a poll may wait on. */
export function pendingWslHostWake(environmentId: string): Promise<void> | null {
  return idleStopped.get(environmentId)?.waking ?? null
}

/** Liveness reports: ready ends the hold; idle (or the distro stopping) means the old murcottd left. */
export function withWslHostIdleStop(
  distro: string,
  connection: WslMurcottdConnection | null,
  status: WslMurcottdConnectionStatus
): WslMurcottdConnectionStatus {
  const environmentId = connection?.environmentId ?? defaultWslMurcottdEnvironmentId(distro)
  const stop = idleStopped.get(environmentId)
  if (status.state === 'ready') {
    clearWslHostIdleStop(environmentId)
  } else if (stop && (status.state === 'idle' || status.state === 'distro-stopped')) {
    stop.exited.resolve()
  }
  // The distro stopping after an idle stop is that stop's doing, not one that offers Start.
  return stop && status.state === 'distro-stopped'
    ? { state: 'idle', terminals: 'unverifiable' }
    : status
}
