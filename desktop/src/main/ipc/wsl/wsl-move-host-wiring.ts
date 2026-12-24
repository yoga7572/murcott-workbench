/** The move driver's connected WSL host: the distro's server, reached through its paired runtime. */
import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import { getPreferredPairingOffer } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { findWslHostDeployment } from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import { murcottdMigrationDestinationFor } from '../../managed-server/lifecycle/murcottd-runtime-conversion-wiring'
import { ensureWslMoveDestinationBrowserLogins } from '../../persistence/moving-wsl-projects/desktop-state/wsl-move-browser-cookie-copy'
import { loadBrowserHub } from '../../browser/hub/browser-hub-loader'
import type { WslMoveHost } from '../../persistence/moving-wsl-projects/execution/wsl-move-driver-ports'
import { commitRemoteMurcottdMigrationCatalog } from '../../managed-server/migration/catalog/murcottd-migration-catalog-client'
import { listRemoteMurcottdRepositories } from '../../managed-server/migration/linking/murcottd-server-repositories'
import { stageRemoteMurcottdMigrationBlobChunk } from '../../managed-server/migration/transfers/murcottd-migration-chunk-client'
import { listRemoteMurcottdFolderCatalog } from '../../managed-server/migration/linking/murcottd-server-folder-workspaces'
import { getWslHostService } from '../../wsl/host-lifecycle/wsl-host-service-instance'
import { defaultWslMurcottdEnvironmentId } from '../../wsl/murcottd/wsl-murcottd-deploy'
import { getRuntimeEnvironmentStatus } from '../runtime-environments/status/runtime-environment-status-probe'
import {
  connectWslMoveHostService,
  wslMoveHostServerState,
  type WslMoveHostConnectMode
} from './wsl-move-host-connect'
import { wslMoveHostHolding } from './wsl-move-host-holding'

export async function connectWslMoveHost(
  userDataPath: string,
  distro: string,
  mode: WslMoveHostConnectMode
): Promise<WslMoveHost | null> {
  const service = getWslHostService()
  const environmentId = defaultWslMurcottdEnvironmentId(distro)
  if (!service || !(await connectWslMoveHostService(service, userDataPath, distro, mode))) {
    return null
  }
  const { activeBrowserRoutePartitionMurcottProfileId, wslHostBrowserRouteStorage } =
    await loadBrowserHub()
  const { environment, notCarried } = await ensureWslMoveDestinationBrowserLogins({
    resolveEnvironment: async () => await resolveEnvironment(userDataPath, environmentId),
    resaveConnection: () => service.resaveConnection(environmentId),
    murcottProfileId: activeBrowserRoutePartitionMurcottProfileId,
    resolveHostStorage: wslHostBrowserRouteStorage
  })
  const status = await getRuntimeEnvironmentStatus(userDataPath, environmentId)
  if (!status.ok) {
    return null
  }
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  const options = environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  const distroGuid =
    (await findWslHostDeployment(userDataPath, environmentId))?.distroId ?? undefined
  return {
    environmentId,
    name: environment.name,
    ...(distroGuid ? { distroGuid } : {}),
    capabilities: status.result.capabilities ?? [],
    ...wslMoveHostServerState(service, environmentId),
    ...(notCarried ? { browserLoginsNotCarried: notCarried } : {}),
    catalog: murcottdMigrationDestinationFor(environment),
    commitWithBlobs: (manifest, expectedBlobs) =>
      commitRemoteMurcottdMigrationCatalog(pairingCode, manifest, { ...options, expectedBlobs }),
    blobs: {
      stageChunk: (request) => stageRemoteMurcottdMigrationBlobChunk(pairingCode, request, options)
    },
    readHolding: async () => {
      const [repositories, folders] = await Promise.all([
        listRemoteMurcottdRepositories(pairingCode, options),
        listRemoteMurcottdFolderCatalog(pairingCode, options)
      ])
      return wslMoveHostHolding(repositories, folders.folderWorkspaces)
    }
  }
}
