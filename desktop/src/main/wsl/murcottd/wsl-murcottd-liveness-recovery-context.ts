/** What liveness recovery reaches for one supervised distro (see recoverWslMurcottd). */
import type { WslMurcottdConnection } from './wsl-murcottd-connection-types'
import type { WslMurcottdConnectionStatus } from './wsl-murcottd-connection-status'
import { cancellableWait } from './wsl-murcottd-liveness-monitor'
import type { WslMurcottdRecoveryContext } from './wsl-murcottd-liveness-recovery'
import {
  noteSupervisedLaunchRefusal,
  type Supervised,
  type WslMurcottdLivenessDependencies,
  type WslMurcottdTimer
} from './wsl-murcottd-liveness-state'

export function supervisedRecoveryContext(
  entry: Supervised,
  deps: WslMurcottdLivenessDependencies,
  supervisor: {
    now: () => number
    schedule: (delayMs: number, task: () => void) => WslMurcottdTimer
    publish: (status: WslMurcottdConnectionStatus) => void
    arm: (connection: WslMurcottdConnection) => Promise<void>
  }
): WslMurcottdRecoveryContext {
  const generation = entry.generation
  // Recovery is never a user act: its reconnect re-checks the distro runs right before spawning.
  const { requireRunning } = deps
  return {
    distro: entry.distro,
    backoff: entry.backoff,
    now: supervisor.now,
    current: () => entry.generation === generation,
    wait: (delayMs) => cancellableWait(entry, supervisor.schedule, delayMs),
    publish: supervisor.publish,
    ensure: (options) =>
      deps.manager.ensure(entry.distro, { ...options, requireRunning }).catch((error: unknown) => {
        noteSupervisedLaunchRefusal(entry, error, generation)
        throw error
      }),
    collectCensus: deps.collectCensus,
    arm: supervisor.arm,
    readRunning: () => deps.readRunning({ distro: entry.distro })
  }
}
