import { resolveEnvironment } from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import {
  isMurcottdUncountedTerminalsDeferral,
  MURCOTTD_UPDATE_TERMINALS_RUNNING_CODE
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import {
  getMurcottdSshDeployment,
  type KnownRuntimeEnvironment,
  type MurcottdSshDeploymentLink
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { getManagedMurcottdFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-murcottd-ssh-owner'
import type { ServeReadiness } from '../../server/serve-readiness'
import { computeLocalMurcottdBuildHash } from '../install/murcottd-local-build-hash'

import type { MurcottdHostTarget } from '../install/murcottd-host-transport'
import type { MurcottdActivationRecord } from '../activation/murcottd-activation-record'
import {
  admitConfirmedIncumbent,
  admitMurcottdRecordForIntent,
  type MurcottdUpdateIntent
} from './murcottd-managed-update-decision'
import {
  type MurcottdTerminalCensus,
  UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { probeActiveMurcottdReadiness } from '../activation/murcottd-active-readiness'
import {
  resolveMurcottdRemoteContext,
  type MurcottdRemoteContext
} from '../install/murcottd-remote-context'
import { MURCOTTD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../../ssh/targets/ssh-target-registry'

const MURCOTTD_BIND_HOST = '127.0.0.1'

// Pinned slots must fail on absent markers rather than silently use host Node.
const MANAGED_MURCOTTD_LEGACY_NODE_PATH = ''

export function requireManagedMurcottdInfrastructure() {
  const targetStore = requireManagedMurcottdTargetStore()
  const connectionManager = getSshConnectionManager()
  if (!connectionManager) {
    throw new Error(
      'SSH is unavailable on this client; this host’s Murcott server is unverifiable.'
    )
  }
  return { connectionManager, targetStore, claims: targetStore.getMurcottdRuntimeClaims() }
}

export function requireManagedMurcottdTargetStore() {
  const targetStore = getSshTargetRegistryStore()
  if (!targetStore) {
    throw new Error('SSH target state is unavailable; this host’s Murcott server is unverifiable.')
  }
  return targetStore
}

export const WSL_HOST_SERVER_ACTION_MESSAGE =
  'Murcott runs this server in a WSL distro for you. To stop it, remove the WSL host in Murcott; to remove the host without contacting its distro, run `murcott-shell environment forget --environment <name> --yes`.'

export async function requireManagedMurcottdEnvironment(
  userDataPath: string,
  selector: string
): Promise<{ environment: KnownRuntimeEnvironment; deployment: MurcottdSshDeploymentLink }> {
  const environment = await resolveEnvironment(userDataPath, selector)
  const deployment = getMurcottdSshDeployment(environment)
  // #49180: a WSL host's server is stopped by removing the host, not by these SSH actions.
  if (environment.murcottdDeployment?.kind === 'wsl') {
    throw new Error(WSL_HOST_SERVER_ACTION_MESSAGE)
  }
  if (!deployment || environment.connectionDependency !== 'ssh-tunnel') {
    throw new Error('This server is not managed through an murcottd SSH deployment.')
  }
  return { environment, deployment }
}

export async function resolveLinkedMurcottdContext(
  environment: KnownRuntimeEnvironment,
  deployment: MurcottdSshDeploymentLink,
  signal?: AbortSignal
): Promise<MurcottdRemoteContext> {
  const { connectionManager, targetStore } = requireManagedMurcottdInfrastructure()
  const target = targetStore.getTarget(deployment.sshTargetId)
  if (
    !target ||
    target.generation !== deployment.sshTargetGeneration ||
    getManagedMurcottdFenceEnvironmentId(target) !== environment.id
  ) {
    throw new Error('The SSH registration for this host’s Murcott server is no longer valid.')
  }
  const connection = await connectionManager.connect(target)
  return resolveMurcottdRemoteContext(target, connection, signal)
}

export function managedMurcottdSlot(
  context: MurcottdRemoteContext<MurcottdHostTarget>,
  port: number,
  signal?: AbortSignal
) {
  return {
    conn: context.connection,
    host: context.host,
    remoteHome: context.remoteHome,
    nodePath: MANAGED_MURCOTTD_LEGACY_NODE_PATH,
    userDataDir: context.userDataDir,
    bindHost: MURCOTTD_BIND_HOST,
    port,
    signal
  }
}

export function managedMurcottdInstallDir(
  context: MurcottdRemoteContext<MurcottdHostTarget>,
  version: string
): string {
  return computeRemoteInstallDir(
    MURCOTTD_INSTALL_MODEL,
    context.remoteHome,
    version,
    context.host.pathFlavor
  )
}

/** Accept readiness only from the build this client holds. */
export function probeManagedMurcottdReadiness(
  context: MurcottdRemoteContext<MurcottdHostTarget>,
  localMurcottdDir: string,
  fullVersion: string,
  signal?: AbortSignal
): Promise<ServeReadiness> {
  return probeActiveMurcottdReadiness(
    {
      conn: context.connection,
      host: context.host,
      remoteInstallDir: managedMurcottdInstallDir(context, fullVersion),
      signal
    },
    { buildHash: computeLocalMurcottdBuildHash(localMurcottdDir), fullVersion }
  )
}

export function managedMurcottdDeployPolicy(
  context: Pick<MurcottdRemoteContext<MurcottdHostTarget>, 'activationRecord'>,
  appVersion: string,
  intent: MurcottdUpdateIntent,
  /** Update anyway's confirmed incumbent: a build activated since then is refused. */
  confirmed?: { incumbentVersion: string | null }
): {
  census: MurcottdTerminalCensus
  recountCensus: () => Promise<MurcottdTerminalCensus>
  releaseIncumbentAdmission: () => Promise<void>
  censusRecord: MurcottdActivationRecord
  admitRecord: (record: MurcottdActivationRecord, candidateVersion: string) => string | null
} {
  // Only the active daemon can count sessions; guessing zero risks restarting live terminals.
  const census: MurcottdTerminalCensus = context.activationRecord.active
    ? UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
    : { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: null }
  return {
    census,
    recountCensus: async () => census,
    releaseIncumbentAdmission: async () => {},
    censusRecord: context.activationRecord,
    // Only the fenced read can reject newer migrated state or rolled-back builds on this unlinked path.
    admitRecord: confirmed
      ? admitConfirmedIncumbent(
          admitMurcottdRecordForIntent(intent, appVersion),
          confirmed.incumbentVersion
        )
      : admitMurcottdRecordForIntent(intent, appVersion)
  }
}

// Force can override live terminal counts, and an answered uncounted census once the planner proves no daemon is running.
export function isForceableMurcottdDeferral(deferral: { code: string; forceable?: true }): boolean {
  return (
    deferral.code === MURCOTTD_UPDATE_TERMINALS_RUNNING_CODE ||
    (deferral.forceable === true && isMurcottdUncountedTerminalsDeferral(deferral.code))
  )
}
