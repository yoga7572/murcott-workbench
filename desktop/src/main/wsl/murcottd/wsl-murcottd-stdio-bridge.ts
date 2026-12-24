/** D2: each accepted loopback socket owns a pinned-Node wsl.exe stdio bridge. Avoid WSL localhost forwarding, whose startup refusal window and network-mode dependence make it unreliable. */
import {
  noteWslMurcottdBridgeKilledUnasked,
  observeWslMurcottdBridgeChannel,
  type WslMurcottdBridgeChannelEvents
} from './wsl-murcottd-bridge-activity'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import {
  MURCOTTD_STDIO_BRIDGE_DEPENDENCIES,
  startMurcottdStdioBridge,
  type MurcottdStdioBridgeDependencies
} from '../../managed-server/lifecycle/murcottd-stdio-bridge-provider'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import { wasWslDistroLastSeenRunningSettled } from '../discovery/wsl-background-distro-gate'
import { settleQueuedWslExits } from '../execution/wsl-running-witness'
import { WSL_UNC_RUNNING_LEASE_MS } from '../filesystem/wsl-path-blocked-distro'
import { assertWslUncPathRunning } from '../filesystem/wsl-unc-access-gate'

// One wsl.exe per socket and no SSH MaxSessions to share; this only bounds a leaky client's spawns.
const WSL_MURCOTTD_STDIO_BRIDGE_MAX_CHANNELS = 64

export type WslMurcottdStdioBridgeOptions = {
  environmentId: string
  /** The distro each bridge child runs in; a dial is refused while it is stopped (E9). */
  distro: string
  /** murcottd's loopback port inside the distro. */
  remotePort: number
  /** 0 picks a free one. */
  localPort: number
  label: string
  /** Each bridged socket's lifetime, for the liveness watch that rides the desktop's sockets. */
  events?: WslMurcottdBridgeChannelEvents
}

export function listenWslMurcottdStdioBridge(
  transport: MurcottdHostTransport,
  options: WslMurcottdStdioBridgeOptions,
  dependencies: MurcottdStdioBridgeDependencies = MURCOTTD_STDIO_BRIDGE_DEPENDENCIES
): Promise<StartedPortForward> {
  const { distro, events } = options
  return startMurcottdStdioBridge(
    transport,
    {
      id: `wsl-murcottd:${options.environmentId}`,
      connectionId: options.environmentId,
      localHost: '127.0.0.1',
      localPort: options.localPort,
      remoteHost: '127.0.0.1',
      remotePort: options.remotePort,
      label: options.label
    },
    {
      ...dependencies,
      openChannel: async (conn, bridge) => {
        // Without a live bridge, an external stop can go unnoticed and the next spawn would boot WSL.
        const bridgeProvesRunning = (): boolean =>
          events?.proving() === true &&
          wasWslDistroLastSeenRunningSettled(distro, { maxAgeMs: WSL_UNC_RUNNING_LEASE_MS })
        let trusted = bridgeProvesRunning()
        if (trusted) {
          await settleQueuedWslExits()
          trusted = bridgeProvesRunning()
        }
        if (!trusted) {
          await assertWslUncPathRunning('', distro, { fresh: true })
        }
        const channel = noteWslMurcottdBridgeKilledUnasked(
          await dependencies.openChannel(conn, bridge),
          distro
        )
        return events ? observeWslMurcottdBridgeChannel(channel, events) : channel
      }
    },
    WSL_MURCOTTD_STDIO_BRIDGE_MAX_CHANNELS
  )
}

type WslMurcottdStdioBridgeListen = (
  transport: MurcottdHostTransport,
  options: WslMurcottdStdioBridgeOptions
) => Promise<StartedPortForward>

/** A persisted local port may be taken by now; a free one beats no connection. */
export async function listenWslMurcottdStdioBridgeOnPreferredPort(
  transport: MurcottdHostTransport,
  options: WslMurcottdStdioBridgeOptions,
  listen: WslMurcottdStdioBridgeListen = listenWslMurcottdStdioBridge
): Promise<StartedPortForward> {
  try {
    return await listen(transport, options)
  } catch (error) {
    if (options.localPort === 0) {
      throw error
    }
    console.warn(
      `[wsl] Could not rebind local port ${options.localPort}; picking another:`,
      error instanceof Error ? error.message : error
    )
    return listen(transport, { ...options, localPort: 0 })
  }
}
