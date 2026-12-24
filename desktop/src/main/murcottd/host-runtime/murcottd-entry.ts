import process from 'node:process'
import { startBackendCore } from '../../backend/core-runtime'
import { resolveUserDataPath } from './murcottd-app-paths'
import { prepareMurcottdCliLauncher } from '../serve-startup/murcottd-cli-launcher'
import { installMurcottdHostAdapters, runMurcottdQuitHandlers } from './murcottd-host-adapters'
import { prepareMurcottdSecretStoreAndMigrate } from '../credentials/murcottd-secret-store-startup'
import type { MurcottdHandle, MurcottdOptions } from '../serve-startup/murcottd-start-contract'
import { stampRuntimeSourceEnv } from '../../../shared/remote-runtime/host-catalog/runtime-source-env'
import { MURCOTT_SERVE_SUPERVISED_ENV } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { trackManagedProviderRelayOwnership } from '../../provider-relay/provider-relay-ownership'

/** Resolve after transport readiness publishes the desktop-compatible serve payload. */
export async function startMurcottd(options: MurcottdOptions = {}): Promise<MurcottdHandle> {
  installMurcottdHostAdapters()
  trackManagedProviderRelayOwnership()
  // Worker-row writers read the boot id synchronously; prime it before any worker starts.
  void import('../../system/system-boot').then(({ readSystemBootId }) => readSystemBootId())
  // Inherited terminal identity must not fence murcottd’s CLI children to the launching desktop.
  stampRuntimeSourceEnv(process.env, null)
  const userDataPath = resolveUserDataPath()
  // Override inherited data roots so CLI-shared Codex homes resolve on this host.
  process.env.MURCOTT_USER_DATA_PATH = userDataPath
  return startBackendCore({
    userDataPath,
    supervised: process.env[MURCOTT_SERVE_SUPERVISED_ENV] === '1',
    options,
    prepareCliLauncher: prepareMurcottdCliLauncher,
    prepareSecrets: prepareMurcottdSecretStoreAndMigrate,
    runQuitHandlers: runMurcottdQuitHandlers
  })
}
