import { encodePairingOffer } from '../../../shared/remote-runtime/pairing/pairing'
import {
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { disconnectRegisteredSshTarget } from '../../ipc/ssh/ssh-session-teardown'
import type { MurcottdMigrationDestinationCatalog } from '../migration/cutover/murcottd-migration-cutover-coordinator'
import {
  abortRemoteMurcottdMigrationCatalog,
  commitRemoteMurcottdMigrationCatalog,
  readRemoteMurcottdMigrationCatalogState,
  stageRemoteMurcottdMigrationCatalog
} from '../migration/catalog/murcottd-migration-catalog-client'
import {
  listRemoteMurcottdRepositories,
  type MurcottdServerRepository
} from '../migration/linking/murcottd-server-repositories'
import {
  stageRemoteMurcottdMigrationBlobChunk,
  stageRemoteMurcottdMigrationSnapshotChunk
} from '../migration/transfers/murcottd-migration-chunk-client'
import { readRemoteMurcottdMigrationCapabilities } from '../migration/catalog/murcottd-migration-capabilities-client'
import { abortRemoteMurcottdMigrationCatalogByReference } from '../migration/catalog/murcottd-migration-catalog-reference-client'
import {
  enableRemoteMurcottdAutomation,
  type EnableServerAutomation
} from '../../persistence/migrating-murcottd-catalog/retained-source/murcottd-migration-moved-automations'
import { censusHostRelayTerminalsFor } from '../../ssh/legacy-relay/endpoints/ssh-host-relay-census-for-target'
import { isBridgeableLease } from '../../ssh/legacy-relay/bridge/legacy-relay-bridge-leases'
import type { MurcottdManagedConversionArgs } from './murcottd-runtime-conversion'

import {
  listRemoteMurcottdFolderCatalog,
  type MurcottdServerFolderCatalog
} from '../migration/linking/murcottd-server-folder-workspaces'

export function murcottdMigrationDestinationFor(
  environment: KnownRuntimeEnvironment
): MurcottdMigrationDestinationCatalog {
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  const options = environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  return {
    readState: (manifest) =>
      readRemoteMurcottdMigrationCatalogState(pairingCode, manifest, options),
    stage: (manifest) => stageRemoteMurcottdMigrationCatalog(pairingCode, manifest, options),
    commit: (manifest) => commitRemoteMurcottdMigrationCatalog(pairingCode, manifest, options),
    abort: (manifest) => abortRemoteMurcottdMigrationCatalog(pairingCode, manifest, options),
    abortByReference: (manifest) =>
      abortRemoteMurcottdMigrationCatalogByReference(pairingCode, manifest, options),
    stageChunk: (request) =>
      stageRemoteMurcottdMigrationSnapshotChunk(pairingCode, request, options),
    readCapabilities: () => readRemoteMurcottdMigrationCapabilities(pairingCode, options),
    stageBlobChunk: (request) =>
      stageRemoteMurcottdMigrationBlobChunk(pairingCode, request, options)
  }
}

export function murcottdServerRepositoriesFor(
  environment: KnownRuntimeEnvironment
): Promise<MurcottdServerRepository[]> {
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  return listRemoteMurcottdRepositories(
    pairingCode,
    environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  )
}

export function murcottdServerFolderCatalogFor(
  environment: KnownRuntimeEnvironment
): Promise<MurcottdServerFolderCatalog> {
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  return listRemoteMurcottdFolderCatalog(
    pairingCode,
    environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  )
}

export function murcottdServerAutomationEnablerFor(
  environment: KnownRuntimeEnvironment
): EnableServerAutomation {
  const pairingCode = encodePairingOffer(getPreferredPairingOffer(environment))
  const options = environment.runtimeId ? { expectedRuntimeId: environment.runtimeId } : {}
  return (automation) => enableRemoteMurcottdAutomation(pairingCode, automation, options)
}

export function conversionCollaborators(): Pick<
  MurcottdManagedConversionArgs,
  | 'destinationFor'
  | 'serverRepositoriesFor'
  | 'serverFolderCatalogFor'
  | 'serverAutomationEnablerFor'
  | 'censusHost'
  | 'isBridgedPaneLease'
  | 'releaseDirectSession'
> {
  return {
    destinationFor: murcottdMigrationDestinationFor,
    serverRepositoriesFor: murcottdServerRepositoriesFor,
    serverFolderCatalogFor: murcottdServerFolderCatalogFor,
    serverAutomationEnablerFor: murcottdServerAutomationEnablerFor,
    censusHost: (target) => censusHostRelayTerminalsFor(target)(),
    isBridgedPaneLease: isBridgeableLease,
    releaseDirectSession: disconnectRegisteredSshTarget
  }
}
