import { MurcottRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import type { MurcottRuntimeService } from '../../runtime/murcott-runtime'
import type { MurcottdOptions } from '../serve-startup/murcottd-start-contract'
import { murcottdCandidateUncommitted } from '../host-lifecycle/murcottd-supervisor-channel'
import { resolveMurcottdWebClientRoot } from '../serve-startup/murcottd-command-arguments'
import {
  clearDesktopRuntimeFallbackPort,
  murcottdWsPortOptions
} from '../serve-startup/murcottd-ws-port-policy'

export function createMurcottdRuntimeRpcServer(
  runtime: MurcottRuntimeService,
  userDataPath: string,
  options: MurcottdOptions,
  bindHost: string,
  onRemoteRuntimeClientReady?: () => void
): MurcottRuntimeRpcServer {
  clearDesktopRuntimeFallbackPort(userDataPath)
  return new MurcottRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    fenceUntilCommitted: murcottdCandidateUncommitted(),
    // Pin operator exposure across restarts; pairing must not silently widen a loopback bind.
    pinnedBindHost: bindHost,
    onRemoteRuntimeClientReady: onRemoteRuntimeClientReady && {
      notify: onRemoteRuntimeClientReady,
      includeForwardedPairings: Boolean(options.pairingAddress)
    },
    serveNetworkSources: {
      allowPublic: options.allowPublic === true,
      refusePublic: options.refusePublic === true,
      pairingAddress: options.pairingAddress ?? null
    },
    webClientRoot: resolveMurcottdWebClientRoot(options.webClientRoot),
    ...murcottdWsPortOptions(options.port)
  })
}
