import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { ServeReadiness } from '../../server/serve-readiness'
import {
  MurcottdManagedIdentityError,
  murcottdIdentityRefusal,
  verifyMurcottdPairingIdentity,
  type MurcottdTunnelIdentity
} from '../../managed-server/lifecycle/murcottd-managed-tunnel-identity'
import { tunneledMurcottdPairingCode } from '../../managed-server/lifecycle/murcottd-tunneled-pairing'
import { getPreferredPairingOffer } from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  buildWithPairingRepair,
  type ManagedMurcottdPairingRecovery
} from '../../managed-server/lifecycle/murcottd-managed-tunnel-pairing-recovery'
import type { WslMurcottdLaunch } from './wsl-murcottd-launch-contract'

/** The managed repair gate a refused enrolled token goes through, for one WSL host. */
export type WslMurcottdPairingRecovery = Omit<ManagedMurcottdPairingRecovery, 'ensure'> & {
  environmentId: string
}

/** Reconnect with enrolled token/pinned host key. Repair refusal once through the gate and verify the replacement; startup offers are for enrollment only. */
export async function resolveWslMurcottdPairing(
  launch: Extract<WslMurcottdLaunch, { outcome: 'ready' }>,
  localPort: number,
  paired: PairingOffer | null,
  verifyIdentity = verifyWslMurcottdIdentity,
  recovery?: WslMurcottdPairingRecovery
): Promise<string> {
  const verified = (offer: PairingOffer | null) =>
    verifyWslMurcottdPairing(launch, localPort, offer, verifyIdentity)
  // First-time pairing has no enrolled token to repair.
  if (!recovery || !paired) {
    return verified(paired)
  }
  let pairingOffer = ''
  await withWslIdentityWording(launch.distro, () =>
    buildWithPairingRepair(
      {
        ...recovery,
        ensure: async (environment) => {
          pairingOffer = await verified(getPreferredPairingOffer(environment))
        }
      },
      recovery.environmentId,
      async () => {
        pairingOffer = await verified(paired)
      }
    )
  )
  return pairingOffer
}

/** An enrolled WSL host's proven refusal names WSL causes and fixes (#49180); a guess stays as it was. */
async function withWslIdentityWording(distro: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run()
  } catch (error) {
    const proven =
      error instanceof MurcottdManagedIdentityError &&
      (error.sealed || error.kind === 'replaced-server')
    throw proven ? MurcottdManagedIdentityError.wslHostServer(distro, error) : error
  }
}

async function verifyWslMurcottdPairing(
  launch: Extract<WslMurcottdLaunch, { outcome: 'ready' }>,
  localPort: number,
  paired: PairingOffer | null,
  verifyIdentity: typeof verifyWslMurcottdIdentity
): Promise<string> {
  const pairingOffer = tunneledMurcottdPairingCode(launch.readiness, localPort, paired)
  const identity = await verifyIdentity(pairingOffer, launch.readiness)
  // A reset, not a restart: the account's key differed before launch and the server serves another.
  if (identity.verdict === 'foreign' && launch.pairedKeyChanged && servesOtherKey(launch, paired)) {
    throw MurcottdManagedIdentityError.wslHostKeyChanged(launch.distro, identity.detail)
  }
  if (identity.verdict === 'foreign' || identity.verdict === 'unpaired') {
    throw murcottdIdentityRefusal(launch.port, identity)
  }
  if (identity.verdict === 'unreachable') {
    console.warn(
      `[wsl] Murcott server in ${launch.distro} did not answer its bridge: ${identity.detail}`
    )
  }
  return pairingOffer
}

/** False only when the server's own startup offer names the paired key; unknown counts as other. */
function servesOtherKey(
  launch: Extract<WslMurcottdLaunch, { outcome: 'ready' }>,
  paired: PairingOffer | null
): boolean {
  const { pairing } = launch.readiness
  const served = pairing.available ? parsePairingCode(pairing.url)?.publicKeyB64 : undefined
  return !served || served !== paired?.publicKeyB64
}

/** Whether the server behind a WSL bridge is the murcottd that published `readiness`. */
export async function verifyWslMurcottdIdentity(
  pairingOffer: string,
  readiness: ServeReadiness
): Promise<MurcottdTunnelIdentity> {
  const offer = parsePairingCode(pairingOffer)
  return offer
    ? verifyMurcottdPairingIdentity(pairedRuntimeConnectionFromOffer(offer), {
        runtimeId: readiness.runtimeId || null
      })
    : {
        verdict: 'foreign',
        detail: 'The Murcott server in WSL published an invalid pairing offer.'
      }
}
