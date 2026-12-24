/** Use the managed SSH repair gate for refused WSL enrollment: serialize, cap attempts and require the pinned host key. Read new offers inside the local distro. */
import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  findWslHostDeployment,
  refreshWslHostPairing
} from '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store'
import type { KnownRuntimeEnvironment } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { readActiveManagedMurcottdReadiness } from '../../managed-server/lifecycle/murcottd-managed-bound-port'
import {
  ManagedMurcottdPairingRepairs,
  type ManagedMurcottdPairingRepairDeps
} from '../../managed-server/lifecycle/murcottd-managed-pairing-repair'

import { MurcottdManagedPairingRepairFailedError } from '../../managed-server/lifecycle/murcottd-managed-pairing-repair-failure'
import { notifyManagedMurcottdPairingRepaired } from '../../managed-server/lifecycle/murcottd-managed-pairing-repaired-listener'
import type { WslMurcottdHostTarget } from './wsl-murcottd-host-target'
import {
  type WslMurcottdHostTransport,
  createWslMurcottdHostTransport
} from './wsl-murcottd-host-transport'
import type { WslMurcottdPairingRecovery } from './wsl-murcottd-pairing-identity'
import {
  assertBackgroundStillRunning,
  assertNoBackgroundStopAtSpawn,
  isBackgroundFenced,
  proveBackgroundRunningNow
} from './wsl-murcottd-background-stop-fences'

type WslMurcottdHostAccess = { target: WslMurcottdHostTarget; connection: WslMurcottdHostTransport }

export function liveWslMurcottdPairingRepairDeps(
  userDataPath: string
): ManagedMurcottdPairingRepairDeps<WslMurcottdHostAccess> {
  const record = async (environmentId: string) => {
    const found = await findWslHostDeployment(userDataPath, environmentId)
    if (!found) {
      throw new MurcottdManagedPairingRepairFailedError('this server is not a WSL host')
    }
    return found
  }
  return {
    resolve: async (environmentId) => await resolveEnvironment(userDataPath, environmentId),
    connect: async (environment: KnownRuntimeEnvironment) => {
      const target: WslMurcottdHostTarget = {
        kind: 'wsl',
        id: environment.id,
        distro: (await record(environment.id)).distro,
        label: environment.name
      }
      // A no-boot connect's repair runs after its deploy, under its still-held stop fence (E9). A
      // terminate nothing has reported yet leaves no note or mark, so each wsl.exe (a loop's too)
      // first proves the distro runs: a live loop's answer, else a running list.
      const connection = createWslMurcottdHostTransport({ target })
      if (isBackgroundFenced(target.distro)) {
        connection.gateSpawns(
          () => assertNoBackgroundStopAtSpawn(target.distro),
          (requestedAt) => proveBackgroundRunningNow(target.distro, requestedAt)
        )
      }
      return { target, connection }
    },
    readReadiness: async (access) => {
      try {
        // A dial the terminate killed may precede this repair: a background one re-proves first.
        await assertBackgroundStillRunning(access.target.distro)
        return await readActiveManagedMurcottdReadiness(access)
      } finally {
        access.connection.dispose()
      }
    },
    ports: async (environment) => {
      const found = await findWslHostDeployment(userDataPath, environment.id)
      return found ? { localPort: found.localPort, remotePort: found.remotePort } : null
    },
    refresh: async (environmentId, pairingCode) => {
      const { localPort, remotePort } = await record(environmentId)
      return (
        await refreshWslHostPairing(userDataPath, environmentId, {
          pairingCode,
          localPort,
          remotePort
        })
      ).environment
    },
    repaired: notifyManagedMurcottdPairingRepaired,
    now: Date.now
  }
}

/** One gate per desktop, so the cap and a standing failure hold across every WSL connect. */
export function createWslMurcottdPairingRecovery(
  userDataPath: string,
  deps: ManagedMurcottdPairingRepairDeps<WslMurcottdHostAccess> = liveWslMurcottdPairingRepairDeps(
    userDataPath
  )
): Omit<WslMurcottdPairingRecovery, 'environmentId'> {
  return { repairs: new ManagedMurcottdPairingRepairs(deps), resolve: deps.resolve }
}
