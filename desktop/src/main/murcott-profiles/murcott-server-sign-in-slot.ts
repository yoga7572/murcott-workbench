import {
  MURCOTT_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY,
  MURCOTT_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY
} from '../../shared/murcott-account-runtime-capabilities'
import type { MurcottServerSignIn } from './murcott-server-sign-in'

export type MurcottServerSignInSource = MurcottServerSignIn | (() => Promise<MurcottServerSignIn>)

let installedSource: MurcottServerSignInSource | null = null
let resolvedInstance: MurcottServerSignIn | null = null
let loadingPromise: Promise<MurcottServerSignIn | null> | null = null
let generation = 0

/** One account per host process; the runtime advertises the capability only once installed. */
export function installMurcottServerSignIn(server: MurcottServerSignInSource | null): void {
  generation += 1
  resolvedInstance?.dispose()
  resolvedInstance = typeof server === 'function' ? null : server
  installedSource = server
  loadingPromise = null
}

export function getMurcottServerSignIn(): MurcottServerSignIn | null {
  return resolvedInstance
}

export function resolveMurcottServerSignIn(): Promise<MurcottServerSignIn | null> {
  if (resolvedInstance) {
    return Promise.resolve(resolvedInstance)
  }
  const source = installedSource
  if (!source) {
    return Promise.resolve(null)
  }
  if (typeof source !== 'function') {
    resolvedInstance = source
    return Promise.resolve(source)
  }
  if (!loadingPromise) {
    const loadGeneration = generation
    const loading = source()
      .then((instance) => {
        if (generation !== loadGeneration) {
          instance.dispose()
          return resolvedInstance
        }
        resolvedInstance = instance
        return instance
      })
      .catch((error) => {
        if (loadingPromise === loading) {
          loadingPromise = null
        }
        throw error
      })
    loadingPromise = loading
  }
  return loadingPromise
}

export function hasMurcottServerSignInInstalled(): boolean {
  return installedSource !== null
}

/** Only a host that installed its account sign-in can be signed in by a client. */
export function murcottAccountRuntimeCapabilities(): string[] {
  return installedSource
    ? [
        MURCOTT_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY,
        MURCOTT_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY
      ]
    : []
}
