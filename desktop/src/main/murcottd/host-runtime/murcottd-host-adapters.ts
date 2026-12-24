import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { MURCOTTD_CLI_PACKAGE_FILENAME } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import {
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import { createNodeServiceEnvironment } from '../../backend/node-service-environment'
import { setSecretStore } from '../../../shared/secure-storage/secret-store'
import { resolveMurcottdInstallRoot, resolveMurcottdPath } from './murcottd-app-paths'
import { getMurcottdCliLauncherPath } from '../serve-startup/murcottd-cli-launcher'
import {
  createMurcottdSecretStore,
  type MurcottdSecretStore
} from '../credentials/murcottd-secret-store'
import { setSpeechServiceFactories } from '../../speech/speech-runtime-service'
import { murcottdSpeechServiceFactories } from './murcottd-speech-services'
import { enableOsTrustForMurcottRequests } from '../../network/node-system-ca'

let quitRegisteredHandlers = (): void => {}

export function runMurcottdQuitHandlers(): void {
  quitRegisteredHandlers()
}

function createNodeAppEnvironment(): AppEnvironment {
  const host = createNodeServiceEnvironment({
    getPath: resolveMurcottdPath,
    getAppPath: () => resolveMurcottdInstallRoot(),
    getVersion: () => process.env.MURCOTT_VERSION ?? '0.0.0-murcottd',
    isPackaged: () => true,
    getCliLauncherPath: getMurcottdCliLauncherPath
  })
  quitRegisteredHandlers = host.runQuitHandlers
  return host.environment
}

let murcottdSecretStore: MurcottdSecretStore | null = null

export async function prepareMurcottdSecretStore(
  keyDir: string,
  userDataPath: string
): Promise<boolean> {
  if (!murcottdSecretStore) {
    throw new Error(
      'murcottd_secret_store_not_installed — call installMurcottdHostAdapters() first'
    )
  }
  return murcottdSecretStore.prepare({ keyDir, userDataPath })
}

/** Stamp the bundle’s own release so inherited desktop versions cannot misidentify this server. */
export function stampMurcottdAppVersion(
  installRoot: () => string = resolveMurcottdInstallRoot
): void {
  let version: unknown
  try {
    const path = join(installRoot(), ...MURCOTTD_CLI_PACKAGE_FILENAME.split('/'))
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    version = parsed && typeof parsed === 'object' && 'version' in parsed ? parsed.version : null
  } catch {
    return
  }
  if (typeof version === 'string' && version.length > 0) {
    process.env.MURCOTT_APP_VERSION = version
  }
}

export function installMurcottdHostAdapters(): void {
  enableOsTrustForMurcottRequests()
  stampMurcottdAppVersion()
  setAppEnvironment(createNodeAppEnvironment())
  murcottdSecretStore = createMurcottdSecretStore()
  setSecretStore(murcottdSecretStore)
  setSpeechServiceFactories(murcottdSpeechServiceFactories)
}
