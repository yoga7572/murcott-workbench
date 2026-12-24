/** C4 recovery uses bounded relaunch backoff, then census before publishing terminal verdicts. Recovery is never a user action, so it needs a confirmed-running distro and never boots one (E9). */
import { MurcottdHostUnsupportedError } from '../../murcottd/diagnostics/murcottd-host-unavailable'
import { murcottdLaunchBlockedCause } from '../../managed-server/activation/murcottd-launch-blocked'
import { wslConnectFailureStatus } from './wsl-murcottd-connection-errors'
import {
  MurcottdManagedIdentityError,
  MurcottdManagedPairingRejectedError
} from '../../managed-server/lifecycle/murcottd-managed-tunnel-identity'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { wslHostStatusDetailText } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslRunningDistrosRead } from '../discovery/wsl-background-distro-gate'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslMurcottdConnection } from './wsl-murcottd-connection-types'
import type { WslMurcottdConnectOptions } from './wsl-murcottd-connection'
import type { WslMurcottdConnectionStatus } from './wsl-murcottd-connection-status'
import type { WslLivenessVerdict } from './wsl-murcottd-liveness-verdict'
import type { WslMurcottdReconnectBackoff } from './wsl-murcottd-reconnect-backoff'
import { openWslConnectStopFence } from './wsl-murcottd-connect-stop-fence'
import {
  assertBackgroundStillRunning,
  holdBackgroundStopFence
} from './wsl-murcottd-background-stop-fences'

export type WslMurcottdRecoveryReason = 'murcottd-exited' | 'distro-restarted' | 'distro-stopped'

export type WslMurcottdRecoveryContext = {
  distro: string
  backoff: WslMurcottdReconnectBackoff
  now: () => number
  /** False once the distro stopped being supervised or a newer recovery took over. */
  current: () => boolean
  wait: (delayMs: number) => Promise<void>
  publish: (status: WslMurcottdConnectionStatus) => void
  ensure: (options: WslMurcottdConnectOptions) => Promise<WslMurcottdConnection>
  collectCensus: (connection: WslMurcottdConnection) => Promise<MurcottdTerminalCensus>
  /** Records the new murcottd's identity and holds a fresh watch. */
  arm: (connection: WslMurcottdConnection) => Promise<void>
  readRunning: () => Promise<WslRunningDistrosRead>
}

/** Ends ready, failed, or with the verdict the background gate found instead (returned). */
export async function recoverWslMurcottd(
  context: WslMurcottdRecoveryContext,
  reason: WslMurcottdRecoveryReason
): Promise<WslLivenessVerdict | null> {
  const terminals = reason === 'murcottd-exited' ? 'unverifiable' : 'exited'
  for (;;) {
    const decision = context.backoff.next(context.now())
    if (decision.kind === 'give-up') {
      const gaveUp = wslHostStatusDetailText('restartGaveUp', {
        distro: context.distro,
        count: decision.attempts
      })
      context.publish({
        state: 'failed',
        reason: gaveUp.text,
        reasonCode: gaveUp.code,
        reasonParams: gaveUp.params,
        terminals
      })
      return null
    }
    const reconnecting = {
      state: 'reconnecting',
      reason,
      attempt: decision.attempt,
      terminals
    } as const
    context.publish({ ...reconnecting, retryInMs: decision.delayMs })
    await context.wait(decision.delayMs)
    if (!context.current()) {
      return null
    }
    // Held from the running read through the census and arm: the census dials the listener after
    // the reconnect's own fence ended, and a stop heard since the read must refuse it (E9).
    const fence = openWslConnectStopFence(context.distro)
    holdBackgroundStopFence(context.distro, fence)
    // A dial `wsl --terminate` killed returns before its stop note: past one, prove the distro runs.
    const assertRunning = async (): Promise<void> => {
      fence.assertNotStopped()
      await assertBackgroundStillRunning(context.distro)
    }
    try {
      const gate = backgroundRecoveryGate(await context.readRunning(), context.distro)
      if (gate || !context.current()) {
        return gate
      }
      const connection = await context.ensure({
        status: {
          pending: { ...reconnecting, retryInMs: null },
          ready: { ...reconnecting, reason: 'census', retryInMs: null }
        }
      })
      if (!context.current()) {
        return null
      }
      await assertRunning()
      // Recount before marking terminals; the daemon may have preserved all sessions across murcottd loss.
      const census = await context.collectCensus(connection)
      // A refused census dial reads as unverifiable; a stop heard during it is no ready host, and
      // arming (watch, heartbeat, backoff reset) must not run against a stopped distro.
      await assertRunning()
      await context.arm(connection)
      await assertRunning()
      if (context.current()) {
        context.publish({ state: 'ready', census })
      }
      return null
    } catch (error) {
      console.warn(
        `[wsl] reconnect to ${context.distro} failed:`,
        error instanceof Error ? error.message : error
      )
      if (!context.current()) {
        return null
      }
      // Provably final (unsupported distro, changed account, sealed refusals, a launch check that
      // won't clear by itself); an unclassified `foreign` answer may be a restart, so it backs off.
      if (
        murcottdLaunchBlockedCause(error)?.retry === false ||
        error instanceof MurcottdHostUnsupportedError ||
        error instanceof MurcottdManagedPairingRejectedError ||
        (error instanceof MurcottdManagedIdentityError &&
          (error.sealed || error.kind === 'replaced-server'))
      ) {
        // A deferred update keeps its Update/Force hints.
        context.publish({ ...wslConnectFailureStatus(error), terminals })
        return null
      }
    } finally {
      fence.dispose()
    }
  }
}

/** null lets a background recovery go ahead: the distro is confirmed running. */
export function backgroundRecoveryGate(
  running: WslRunningDistrosRead,
  distro: string
): WslLivenessVerdict | null {
  if (running.status !== 'confirmed') {
    return { kind: 'unverifiable', reason: 'running-list-unavailable' }
  }
  const key = wslDistroHolderKey(distro)
  return running.distros.some((candidate) => wslDistroHolderKey(candidate) === key)
    ? null
    : { kind: 'distro-stopped', corroborated: false }
}
