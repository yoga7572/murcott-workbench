import type { WslHostDeferredUpdate } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { MurcottdTunnelIdentity } from '../../managed-server/lifecycle/murcottd-managed-tunnel-identity'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import type { WslMurcottdConnectionStatus } from './wsl-murcottd-connection-status'
import type { WslMurcottdDeployOptions, WslMurcottdLaunch } from './wsl-murcottd-launch-contract'
import type { WslMurcottdHostTarget } from './wsl-murcottd-host-target'
import type { WslMurcottdPairingRecovery } from './wsl-murcottd-pairing-identity'
import type { WslMurcottdStdioBridgeOptions } from './wsl-murcottd-stdio-bridge'

/** One open bridge to a distro's murcottd, as the connection manager publishes it. */
export type WslMurcottdConnection = {
  distro: string
  environmentId: string
  /** The loopback port on this machine the pairing offer points at. */
  localPort: number
  /** murcottd's port inside the distro. */
  remotePort: number
  fullVersion: string
  /** murcottd's pid inside the distro, from its pid file; null when unreadable. */
  pid: number | null
  /** The Linux account murcottd runs as; null when the launch couldn't read it. */
  linuxUser: string | null
  /** The distro's default account when it differs from `linuxUser`. */
  defaultLinuxUser: string | null
  /** murcottd's pairing code, with its endpoint rewritten to `ws://127.0.0.1:<localPort>`. */
  pairingOffer: string
  /** An app update the incumbent `fullVersion` is waiting to take (live terminals). */
  deferredUpdate: WslHostDeferredUpdate | null
  close(): Promise<void>
}

export type WslMurcottdConnectionDependencies = {
  holder?: WslDistroHolder
  getPairingOffer?: (environmentId: string) => PairingOffer | null | Promise<PairingOffer | null>
  /** The bridge port the host's record saved: rebinding it keeps the pairing across app restarts. */
  recordedLocalPort?: (environmentId: string) => number | null | Promise<number | null>
  deployAndLaunch?: (
    distro: string,
    options: WslMurcottdDeployOptions
  ) => Promise<WslMurcottdLaunch>
  createTransport?: (target: WslMurcottdHostTarget) => MurcottdHostTransport
  listen?: (
    transport: MurcottdHostTransport,
    options: WslMurcottdStdioBridgeOptions
  ) => Promise<StartedPortForward>
  verifyIdentity?: (
    pairingOffer: string,
    readiness: ServeReadiness
  ) => Promise<MurcottdTunnelIdentity>
  /** Re-pairs a refused enrolled token; without it a refusal fails the connect. */
  pairingRecovery?: Omit<WslMurcottdPairingRecovery, 'environmentId'>
  /** A connection (re)opened, its offer changed, or its status moved; null once it closed. */
  onChange?: (
    distro: string,
    connection: WslMurcottdConnection | null,
    status: WslMurcottdConnectionStatus
  ) => void
}
