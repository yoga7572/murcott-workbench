import type {
  MurcottHooks,
  RepoHookSettings,
  SetupRunPolicy
} from '../../workspace-setup/murcott-yaml-hook-types'
import type { SetupConfig } from '../../workspace-setup/hooks/murcott-hook-setup-config'
export type GroupHookCheckResult = {
  status?: 'ok' | 'error'
  hasHooks: boolean
  hooks: MurcottHooks | null
  mayNeedUpdate: boolean
  unavailable?: 'wsl-distro-stopped' | 'wsl-distro-unverifiable'
  hookSettings?: RepoHookSettings
  setupRunPolicy: SetupRunPolicy
  setupConfig: SetupConfig | null
}
