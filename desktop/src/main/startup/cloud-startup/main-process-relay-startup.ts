import { app } from 'electron'
import { getProfileUserDataPath } from '../../murcott-profiles/profile-storage-paths'
import type { MurcottRuntimeRpcServer } from '../../runtime/rpc/server/runtime-rpc'
import { installRelayHost } from '../../runtime/mobile-cloud-relay/relay-host-install'
import { publishDesktopRelayStatus } from './main-process-relay-status'
import { mainProcessState as state } from '../main-process-state'
import { isMainProcessCloudFenced } from './cloud-lifecycle'

/**
 * The desktop's or Electron `murcott-shell serve`'s relay, as this process's own Murcott account, so phones
 * reach it without a direct path. Register before proxy readiness; the install waits for it.
 */
export function startMainProcessRelayService(runtimeRpc: MurcottRuntimeRpcServer): void {
  if (isMainProcessCloudFenced()) {
    return
  }
  state.core.relayHost = installRelayHost({
    runtimeRpc,
    userDataPath: getProfileUserDataPath(),
    appVersion: app.getVersion(),
    whenNetworkReady: state.initialProxyApplicationReady,
    isFenced: isMainProcessCloudFenced,
    onStatus: publishDesktopRelayStatus
  })
}
