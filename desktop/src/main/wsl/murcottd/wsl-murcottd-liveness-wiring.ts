/** C7 supplies visible demand; these production probes serve the WSL liveness supervisor. */
import {
  probeThenWatchWslMurcottdBridges,
  type WslMurcottdBridgeActivity
} from './wsl-murcottd-bridge-activity'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import {
  type MurcottdTerminalCensus,
  UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { requestMurcottdTerminalCensus } from '../../managed-server/lifecycle/murcottd-terminal-census-client'
import { subscribeSystemPowerLifecycle } from '../../power/system-power-lifecycle'
import {
  deferUntilWslDistroRunning,
  readSettledConfirmedRunningWslDistros
} from '../discovery/wsl-background-distro-gate'
import { readWslMurcottdLivenessRunning } from './wsl-murcottd-liveness-running-read'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { readWslGuestIdentity } from '../execution/wsl-guest-process-identity'
import type { WslMurcottdConnection } from './wsl-murcottd-connection-types'
import type { WslMurcottdConnectionManager } from './wsl-murcottd-connection'
import { defaultWslMurcottdEnvironmentId } from './wsl-murcottd-deploy'
import { requireConfirmedRunning } from './wsl-murcottd-connection-errors'
import { WslMurcottdLivenessSupervisor } from './wsl-murcottd-liveness-supervisor'
import { withStopFencedWslLivenessTransport } from './wsl-murcottd-liveness-transport'
import { assertBackgroundStillRunning } from './wsl-murcottd-background-stop-fences'
import { openWslMurcottdWatch, unverifiableWslMurcottdWatch } from './wsl-murcottd-watch'
import { isWslHostIdleStopped } from '../host-lifecycle/wsl-host-idle-stop'

function targetFor(distro: string, environmentId = defaultWslMurcottdEnvironmentId(distro)) {
  return { kind: 'wsl' as const, id: environmentId, distro, label: distro }
}

/** Every session counts (activation time 0): liveness asks how many survived, not how new. */
function collectWslMurcottdCensus(
  connection: WslMurcottdConnection
): Promise<MurcottdTerminalCensus> {
  const offer = parsePairingCode(connection.pairingOffer)
  return offer
    ? requestMurcottdTerminalCensus(pairedRuntimeConnectionFromOffer(offer), 0)
    : Promise.resolve(UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS)
}

export function createWslMurcottdLivenessSupervisor(options: {
  manager: WslMurcottdConnectionManager
  bridgeActivity: WslMurcottdBridgeActivity
  holder: WslDistroHolder
  hasUserVisibleWork: (distro: string) => boolean | Promise<boolean>
}): WslMurcottdLivenessSupervisor {
  return new WslMurcottdLivenessSupervisor({
    manager: options.manager,
    readRunning: readWslMurcottdLivenessRunning,
    readIdentity: (distro, murcottdPid) =>
      withStopFencedWslLivenessTransport(
        targetFor(distro),
        (transport) => readWslGuestIdentity(transport, murcottdPid),
        () => null
      ),
    openWatch: (connection) =>
      probeThenWatchWslMurcottdBridges(
        () =>
          withStopFencedWslLivenessTransport(
            targetFor(connection.distro, connection.environmentId),
            (transport) => openWslMurcottdWatch(transport, connection.remotePort),
            unverifiableWslMurcottdWatch
          ),
        options.bridgeActivity,
        connection.environmentId
      ),
    collectCensus: collectWslMurcottdCensus,
    hasUserVisibleWork: options.hasUserVisibleWork,
    // Registered hosts use the default id; the idle-stop close lands before the exit's settle ends.
    wasIdleStopped: (distro) => isWslHostIdleStopped(defaultWslMurcottdEnvironmentId(distro)),
    deferUntilRunning: deferUntilWslDistroRunning,
    requireRunning: async (distro) =>
      requireConfirmedRunning(await readSettledConfirmedRunningWslDistros(distro), distro),
    assertStillRunning: assertBackgroundStillRunning,
    // Liveness is background work: the holder may re-spawn only into a distro that runs (E9).
    ensureHolder: (distro) =>
      options.holder.ensureHeld(distro, {
        requireRunning: async () =>
          requireConfirmedRunning(await readSettledConfirmedRunningWslDistros(distro), distro)
      }),
    subscribePower: subscribeSystemPowerLifecycle
  })
}
