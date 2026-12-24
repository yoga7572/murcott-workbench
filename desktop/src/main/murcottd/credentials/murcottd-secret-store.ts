// Always report available to prevent plaintext fallback; throw on seal/unseal when the key is unavailable.
import type { SecretStore } from '../../../shared/secure-storage/secret-store'
import { sweepStaleRecordStaging } from './murcottd-secret-key-record'
import {
  murcottdSecretStatePath,
  resolveState,
  type MurcottdSecretStorePrepareOptions,
  type StoreState
} from './murcottd-secret-key-resolution'
import { openMurcottdSecret, sealMurcottdSecret } from './murcottd-secret-sealing'
import { describeMurcottdHostKeyGap } from './murcottd-secret-protection-gap'

export type MurcottdSecretStore = SecretStore & {
  prepare(options: MurcottdSecretStorePrepareOptions): Promise<boolean>
}

export function createMurcottdSecretStore(
  log: (message: string) => void = (message) => console.warn(message)
): MurcottdSecretStore {
  let state: StoreState = { kind: 'pending' }
  const readyKey = (): Buffer => {
    if (state.kind === 'ready') {
      return state.key
    }
    throw new Error(
      state.kind === 'unavailable'
        ? state.message
        : 'murcottd_secret_store_not_prepared — the headless secret store has not loaded its key yet'
    )
  }
  return {
    isEncryptionAvailable: () => state.kind !== 'plaintext',
    encryptString: (plainText) => sealMurcottdSecret(readyKey(), plainText),
    decryptString: (cipher) => openMurcottdSecret(readyKey(), cipher),
    describeProtectionGap: () => {
      switch (state.kind) {
        case 'ready':
          return state.gap
        case 'unavailable':
          return state.message
        case 'plaintext':
          return state.reason
        case 'pending':
          return "Murcott's headless server has not loaded its credential key yet."
      }
    },
    describeSealing: () => {
      switch (state.kind) {
        case 'ready':
          return { kind: 'host-key', warning: state.gap ?? describeMurcottdHostKeyGap(false) }
        case 'unavailable':
          return { kind: 'none', reason: state.message }
        case 'plaintext':
          return { kind: 'none', reason: state.reason }
        case 'pending':
          return {
            kind: 'none',
            reason: "Murcott's headless server has not loaded its credential key yet."
          }
      }
    },
    async prepare(next) {
      sweepStaleRecordStaging(murcottdSecretStatePath(next))
      state = await resolveState(next, log)
      return state.kind === 'ready'
    }
  }
}
