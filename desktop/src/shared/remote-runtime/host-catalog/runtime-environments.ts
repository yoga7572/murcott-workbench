import '../pairing/pairing'
import { pairedTeammateViewAuth } from '../pairing/paired-teammate-views'
import { PAIRING_OFFER_VERSION, type PairingOffer } from '../pairing/mobile-relay-pairing-offer'
import {
  pairedRuntimeConnectionFromOffer,
  type PairedRuntimeConnection
} from '../pairing/paired-runtime-connection'
import {
  isRuntimeRelayEndpoint,
  redactRuntimeRelayEndpoint
} from '../pairing/runtime-relay-endpoint'
import { sharedHostConnection } from '../pairing/shared-host-keys'
import type { WslHostServerStop } from '../wsl-hosts/wsl-host-types'
import {
  KnownRuntimeEnvironmentSchema,
  type KnownRuntimeEnvironment,
  type MurcottdDeploymentLink,
  type MurcottdSshDeploymentLink,
  type MurcottdWslDeploymentLink,
  type PublicRuntimeAccessEndpoint,
  type RuntimeEnvironmentSource,
  type RuntimeSshTunnelLink
} from './runtime-environment-schemas'

export {
  RuntimeAccessEndpointSchema,
  PublicRuntimeAccessEndpointSchema,
  RuntimeEnvironmentSourceSchema,
  RuntimeSshTunnelLinkSchema,
  MurcottdSshDeploymentLinkSchema,
  MurcottdDeploymentLinkSchema,
  RuntimeSshAccessLinkSchema,
  RuntimeSshAccessOperationSchema,
  PersistedRuntimeEnvironmentSchema,
  KnownRuntimeEnvironmentSchema,
  RuntimeEnvironmentStoreSchema,
  getPreferredLoopbackRuntimePort,
  type PublicRuntimeAccessEndpoint,
  type RuntimeEnvironmentSource,
  type RuntimeSshTunnelLink,
  type MurcottdSshDeploymentLink,
  type MurcottdDeploymentLink,
  type RuntimeSshAccessOperation,
  type PersistedRuntimeEnvironment,
  type KnownRuntimeEnvironment,
  type RuntimeEnvironmentStore
} from './runtime-environment-schemas'

/** The managed deployment Murcott owns over SSH; undefined for none or a WSL one. */
export function getMurcottdSshDeployment(environment: {
  murcottdDeployment?: MurcottdDeploymentLink | null
}): MurcottdSshDeploymentLink | undefined {
  const deployment = environment.murcottdDeployment
  return deployment && deployment.kind !== 'wsl' ? deployment : undefined
}

export type PublicKnownRuntimeEnvironment = Omit<KnownRuntimeEnvironment, 'endpoints'> & {
  endpoints: PublicRuntimeAccessEndpoint[]
  /** Digest of the host's persisted E2EE public key, which its pairing handshake proves. */
  hostKeyFingerprint?: string
  /** Orchestration peer fingerprint (base64url SHA-256 of raw host public key bytes) for direct pairings. */
  peerFingerprint?: string
}

/** `serverStop` only for a host whose owning service stops a server (a WSL host, E11). */
export type RuntimeEnvironmentRemoval = {
  removed: PublicKnownRuntimeEnvironment
  serverStop?: WslHostServerStop
}

export function redactRuntimeEnvironment(
  environment: KnownRuntimeEnvironment
): PublicKnownRuntimeEnvironment {
  return {
    ...environment,
    endpoints: environment.endpoints.map(
      ({ deviceToken: _deviceToken, publicKeyB64: _key, ...rest }) => ({
        ...rest,
        endpoint: redactRuntimeRelayEndpoint(rest.endpoint)
      })
    )
  }
}

export function createEnvironmentFromPairingOffer(args: {
  id: string
  name: string
  now: number
  offer: PairingOffer
  runtimeId?: string | null
  hostPlatform?: NodeJS.Platform
  source?: RuntimeEnvironmentSource
  connectionDependency?: 'ssh-tunnel'
}): KnownRuntimeEnvironment {
  const endpointId = `ws-${args.id}`
  return KnownRuntimeEnvironmentSchema.parse({
    id: args.id,
    name: args.name,
    createdAt: args.now,
    updatedAt: args.now,
    pairingRevision: args.now,
    ...(args.offer.pairedDeviceId ? { pairedDeviceId: args.offer.pairedDeviceId } : {}),
    lastUsedAt: null,
    runtimeId: args.runtimeId ?? null,
    ...(args.hostPlatform ? { hostPlatform: args.hostPlatform } : {}),
    ...(args.source ? { source: args.source } : {}),
    ...(args.connectionDependency ? { connectionDependency: args.connectionDependency } : {}),
    endpoints: [
      {
        id: endpointId,
        kind: 'websocket',
        label: 'WebSocket',
        endpoint: args.offer.endpoint,
        deviceToken: args.offer.deviceToken,
        publicKeyB64: args.offer.publicKeyB64
      }
    ],
    preferredEndpointId: endpointId
  })
}

export function isEphemeralVmRuntimeEnvironment(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source'>
): boolean {
  return environment.source === 'ephemeral-vm'
}

export function isUserManagedRuntimeEnvironment(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source'>
): boolean {
  return !isEphemeralVmRuntimeEnvironment(environment)
}

/** Only the user re-pairs these, with an access link; Murcott pairs managed and cloud servers itself. */
export function isRepairableWithAccessLink(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source' | 'murcottdDeployment'>
): boolean {
  return !environment.murcottdDeployment && isUserManagedRuntimeEnvironment(environment)
}

/** Who pairs a server that refused this desktop: the user with a link, Murcott over SSH, or Murcott on Connect. */
export type RuntimePairingRepairRoute = 'access-link' | 'ssh' | 'connect'

export function runtimePairingRepairRoute(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source' | 'murcottdDeployment'>
): RuntimePairingRepairRoute {
  if (getMurcottdSshDeployment(environment)) {
    return 'ssh'
  }
  return isRepairableWithAccessLink(environment) ? 'access-link' : 'connect'
}

/** Paired by the user with an access link and reached directly: a refusal there is fixed by a new link. Relay keeps Retry. */
export function isDirectUserPairedRuntimeEnvironment(
  environment: Pick<
    PublicKnownRuntimeEnvironment,
    'source' | 'murcottdDeployment' | 'endpoints' | 'preferredEndpointId'
  >
): boolean {
  if (runtimePairingRepairRoute(environment) !== 'access-link') {
    return false
  }
  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  return endpoint !== undefined && !isRuntimeRelayEndpoint(endpoint.endpoint)
}

/** A WSL distro added as a host; keyed by its deployment record's kind, never by its name. */
export function isWslHostRuntimeEnvironment<
  T extends { murcottdDeployment?: MurcottdDeploymentLink | null }
>(environment: T): environment is T & { murcottdDeployment: MurcottdWslDeploymentLink } {
  return environment.murcottdDeployment?.kind === 'wsl'
}

/**
 * A server the generic remote-server surfaces list (Settings, status bar, server updates):
 * neither a recipe VM nor a WSL host, which each have their own place.
 */
export function isListedRemoteServer(
  environment: Pick<PublicKnownRuntimeEnvironment, 'source' | 'murcottdDeployment'>
): boolean {
  return isUserManagedRuntimeEnvironment(environment) && !isWslHostRuntimeEnvironment(environment)
}

type PreferredEndpointSource = Pick<
  KnownRuntimeEnvironment,
  'name' | 'endpoints' | 'preferredEndpointId' | 'pairedDeviceId'
> & { id?: string }

export function preferredEndpoint(environment: PreferredEndpointSource) {
  const endpoint =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  if (!endpoint) {
    throw new Error(`Environment ${environment.name} has no access endpoints`)
  }
  return endpoint
}

export function getPreferredPairedRuntimeConnection(
  environment: PreferredEndpointSource
): PairedRuntimeConnection {
  const endpoint = preferredEndpoint(environment)
  const connection =
    sharedHostConnection(endpoint, environment.pairedDeviceId) ??
    pairedRuntimeConnectionFromOffer({
      endpoint: endpoint.endpoint,
      deviceToken: endpoint.deviceToken,
      publicKeyB64: endpoint.publicKeyB64,
      pairedDeviceId: environment.pairedDeviceId
    })
  // The owner's paired device viewing a teammate's workspace names it on its own connection there.
  const teammateView = pairedTeammateViewAuth(environment.id)
  return teammateView && connection.credential.kind === 'token'
    ? { ...connection, credential: { ...connection.credential, teammateView } }
    : connection
}

export function getPreferredPairingOffer(environment: PreferredEndpointSource): PairingOffer {
  const endpoint = preferredEndpoint(environment)
  return {
    v: PAIRING_OFFER_VERSION,
    endpoint: endpoint.endpoint,
    deviceToken: endpoint.deviceToken,
    publicKeyB64: endpoint.publicKeyB64,
    ...(environment.pairedDeviceId ? { pairedDeviceId: environment.pairedDeviceId } : {})
  }
}

/** The SSH tunnel a server is reached through; only murcottdDeployment also grants lifecycle ownership. */
export function getRuntimeSshAccess(
  environment: Pick<KnownRuntimeEnvironment, 'murcottdDeployment' | 'sshAccess'>
): RuntimeSshTunnelLink | undefined {
  return getMurcottdSshDeployment(environment) ?? environment.sshAccess
}
