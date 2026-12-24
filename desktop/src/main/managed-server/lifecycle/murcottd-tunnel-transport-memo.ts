export type MurcottdTunnelTransport = 'tcp_forward' | 'stdio_bridge'

const transports = new Map<string, MurcottdTunnelTransport>()

export function rememberMurcottdTunnelTransport(
  targetId: string,
  transport: MurcottdTunnelTransport
): void {
  transports.set(targetId, transport)
}

export function knownMurcottdTunnelTransport(targetId: string): MurcottdTunnelTransport | null {
  return transports.get(targetId) ?? null
}
