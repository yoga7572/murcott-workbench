import {
  MURCOTT_SCRUB_SAFE_LAUNCH_ENV,
  MURCOTT_SCRUB_SAFE_PANE_ENV
} from '../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { toLinuxPath } from '../../shared/file-access/wsl-paths'
import { prependMurcottCliDirToChildPath } from '../cli/launchers/murcott-cli-child-path'
import { getManagedWslCliDir, getWslCliCommandName } from '../cli/wsl/wsl-managed-cli'
import { WSL_MANAGED_CLI_PATH_RESTORE } from '../wsl/execution/wsl-managed-cli-path-restore'

// A hook isn't a pane: an Murcott started from an Murcott terminal must not lend that pane's identity.
const INHERITED_PANE_IDENTITY_KEYS = [
  'MURCOTT_TERMINAL_HANDLE',
  'MURCOTT_PANE_KEY',
  MURCOTT_SCRUB_SAFE_PANE_ENV,
  'MURCOTT_TAB_ID',
  'MURCOTT_AGENT_LAUNCH_TOKEN',
  MURCOTT_SCRUB_SAFE_LAUNCH_ENV,
  'MURCOTT_WORKSPACE_ID',
  'MURCOTT_WORKTREE_ID'
] as const

/** Give an in-process hook this app's `murcott-shell` CLI, as terminals get it. */
export function applyHostHookMurcottCliEnv(env: Record<string, string | undefined>): void {
  for (const key of INHERITED_PANE_IDENTITY_KEYS) {
    delete env[key]
  }
  if (!hasAppEnvironment()) {
    return
  }
  const app = getAppEnvironment()
  const userDataPath = app.getPath('userData')
  const childEnv = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  childEnv.MURCOTT_USER_DATA_PATH = userDataPath
  prependMurcottCliDirToChildPath(childEnv, {
    isPackaged: app.isPackaged(),
    userDataPath,
    resourcesPath: process.resourcesPath ?? null
  })
  for (const key of Object.keys(env)) {
    if (!(key in childEnv)) {
      delete env[key]
    }
  }
  Object.assign(env, childEnv)
}

/**
 * The guest env and a script prefix that puts the managed WSL CLI first on PATH. Inherited pane
 * identity is blanked, since wsl.exe would otherwise carry the host's values in through WSLENV.
 */
export function wslHookMurcottCliEnv(): { env: Record<string, string>; scriptPrefix: string } {
  const blankedIdentity = Object.fromEntries(INHERITED_PANE_IDENTITY_KEYS.map((key) => [key, '']))
  if (!hasAppEnvironment()) {
    return { env: blankedIdentity, scriptPrefix: '' }
  }
  const app = getAppEnvironment()
  const userDataPath = app.getPath('userData')
  const managedCliDir = getManagedWslCliDir({
    isPackaged: app.isPackaged(),
    userDataPath,
    ...(process.resourcesPath ? { resourcesPath: process.resourcesPath } : {})
  })
  if (!managedCliDir) {
    return { env: blankedIdentity, scriptPrefix: '' }
  }
  return {
    env: {
      ...blankedIdentity,
      MURCOTT_WSL_CLI_DIR: toLinuxPath(managedCliDir),
      MURCOTT_CLI_COMMAND: getWslCliCommandName(app.isPackaged()),
      MURCOTT_USER_DATA_PATH: toLinuxPath(userDataPath)
    },
    scriptPrefix: `${WSL_MANAGED_CLI_PATH_RESTORE}\n`
  }
}
