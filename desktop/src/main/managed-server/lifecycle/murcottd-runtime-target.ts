import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { resolveMurcottdDeploymentTargetFacts } from '../install/murcottd-deployment-target'
import { MurcottdHostUnsupportedError } from '../../murcottd/diagnostics/murcottd-host-unavailable'
import type { MurcottdHostTransport } from '../install/murcottd-host-transport'
import { pinnedRuntimeTargetForHost } from '../install/pinned-runtime-host-target'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

/** Lets a caller that knows the host kind add its own fix; the message is the one SSH shows. */
export class MurcottdHostGlibcUnsupportedError extends MurcottdHostUnsupportedError {
  constructor(target: string, glibc: string) {
    super(`No Murcott runtime supports ${target} with glibc ${glibc}.`)
  }
}

export async function resolveMurcottdRuntimeTarget(options: {
  conn: MurcottdHostTransport
  host: RemoteHostPlatform
  signal?: AbortSignal
  exec?: (command: string) => Promise<string>
}): Promise<NodeRuntimeTarget> {
  const facts = await resolveMurcottdDeploymentTargetFacts(options)
  const target = pinnedRuntimeTargetForHost(facts)
  if (!target) {
    const glibc = facts.glibc ? `${facts.glibc.major}.${facts.glibc.minor}` : 'unknown'
    throw new MurcottdHostGlibcUnsupportedError(facts.target, glibc)
  }
  return target
}
