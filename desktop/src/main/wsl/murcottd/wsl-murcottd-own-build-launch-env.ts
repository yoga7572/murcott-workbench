import { hostMallocTunablesLaunchEnv } from '../../memory/host-malloc-tunables'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'

/** An older slot would leak GLIBC_TUNABLES to user shells, so only this build's own slot gets it. */
export function withOwnBuildLaunchEnv<T extends MurcottdHostTransport>(
  conn: T,
  ownBuildVersion: () => string | null
): T {
  const murcottdLaunchEnv: MurcottdHostTransport['murcottdLaunchEnv'] = async (launch) => [
    ...((await conn.murcottdLaunchEnv?.(launch)) ?? []),
    ...(launch.fullVersion === ownBuildVersion() ? hostMallocTunablesLaunchEnv() : [])
  ]
  // Delegate rather than spread so prototype methods survive; #private fields would still need explicit forwarding.
  return Object.create(conn, { murcottdLaunchEnv: { value: murcottdLaunchEnv } })
}
