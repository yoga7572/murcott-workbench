// Lost channels drop their sockets but keep the listener; tunnel reconnect logic owns recovery.
import { MurcottdStdioBridgeUnavailableError } from '../../murcottd/diagnostics/murcottd-host-unavailable'
import type { MurcottdHostTransport } from '../install/murcottd-host-transport'
import {
  checkMurcottdStdioBridge,
  openMurcottdStdioBridgeChannel,
  resolveMurcottdStdioBridge,
  type MurcottdStdioBridge
} from './murcottd-stdio-bridge'
import { listenMurcottdStdioBridge } from './murcottd-stdio-bridge-listener'

import type { RemoteCommandChannel } from '../install/remote-install-transport'
import type { SshConnection } from '../../ssh/connection/ssh-connection'
import type {
  PortForwardStartOptions,
  SshPortForwardProvider,
  StartedPortForward
} from '../../ssh/port-forwarding/ssh-port-forward-provider'

export type MurcottdStdioBridgeDependencies = {
  resolveBridge: (conn: MurcottdHostTransport, port: number) => Promise<MurcottdStdioBridge>
  checkBridge: (conn: MurcottdHostTransport, bridge: MurcottdStdioBridge) => Promise<unknown>
  openChannel: (
    conn: MurcottdHostTransport,
    bridge: MurcottdStdioBridge
  ) => Promise<RemoteCommandChannel>
}

export const MURCOTTD_STDIO_BRIDGE_DEPENDENCIES: MurcottdStdioBridgeDependencies = {
  resolveBridge: resolveMurcottdStdioBridge,
  checkBridge: checkMurcottdStdioBridge,
  openChannel: openMurcottdStdioBridgeChannel
}

export class MurcottdStdioBridgePortForwardProvider implements SshPortForwardProvider {
  constructor(
    private readonly dependencies: MurcottdStdioBridgeDependencies = MURCOTTD_STDIO_BRIDGE_DEPENDENCIES
  ) {}

  canHandle(conn: SshConnection): boolean {
    return conn.getClient() !== null || conn.usesSystemSshTransport()
  }

  start(conn: SshConnection, options: PortForwardStartOptions): Promise<StartedPortForward> {
    return startMurcottdStdioBridge(conn, options, this.dependencies)
  }
}

export async function startMurcottdStdioBridge(
  host: MurcottdHostTransport,
  options: PortForwardStartOptions,
  deps: MurcottdStdioBridgeDependencies,
  maxChannels?: number
): Promise<StartedPortForward> {
  let bridge: Promise<MurcottdStdioBridge> | null = null
  // Retry failed bridge resolution on the next socket.
  const resolveBridge = (): Promise<MurcottdStdioBridge> => {
    bridge ??= deps.resolveBridge(host, options.remotePort).catch((error: unknown) => {
      bridge = null
      throw error
    })
    return bridge
  }
  try {
    await deps.checkBridge(host, await resolveBridge())
  } catch (error) {
    if (error instanceof MurcottdStdioBridgeUnavailableError) {
      throw error
    }
    // Lost contact does not prove bridge absence; let new sockets resolve it again.
    console.warn('[ssh] Murcott stdio bridge check was unverifiable:', error)
  }
  return listenMurcottdStdioBridge(
    options,
    async () => {
      const resolved = await resolveBridge()
      return { channel: await deps.openChannel(host, resolved), mode: resolved.mode }
    },
    maxChannels
  )
}
