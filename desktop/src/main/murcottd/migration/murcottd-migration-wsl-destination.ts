// In-place WSL moves require the desktop-launched murcottd in the source distro to own the unchanged paths.
import type { MurcottdMigrationManifestSource } from '../../../shared/murcottd-migration/murcottd-migration-manifest'
import { isMurcottdMigrationLocalWslSource } from '../../../shared/murcottd-migration/murcottd-migration-source-kind'
import { isWslHostMurcottdProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { MURCOTTD_WSL_DISTRO_GUID_ENV } from '../../../shared/remote-runtime/serve-supervisor/murcottd-server-launch-env'

export const MURCOTTD_MIGRATION_SOURCE_NOT_THIS_HOST = 'murcottd_migration_source_not_this_host'

export function servesLocalWslMigrationSource(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  return isWslHostMurcottdProcess(env, platform)
}

// E2E hosts stand in for a WSL host's murcottd; a real one is identified by isWslHostMurcottdProcess.
export const MURCOTT_E2E_WSL_MOVE_DESTINATION_ENV = 'MURCOTT_E2E_WSL_MOVE_DESTINATION'

/**
 * Whether this host is a WSL move's destination: it installs moved panes' terminal history and
 * serves their stored scrollback. Every other host keeps that wire surface off.
 */
export function servesWslMovedPaneHistory(env: NodeJS.ProcessEnv = process.env): boolean {
  return isWslHostMurcottdProcess(env) || env[MURCOTT_E2E_WSL_MOVE_DESTINATION_ENV] === '1'
}

export function assertMurcottdMigrationSourceServedHere(
  source: MurcottdMigrationManifestSource,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): void {
  if (!isMurcottdMigrationLocalWslSource(source)) {
    return
  }
  // WSL distro names and their UNC forms are case-insensitive.
  const distro = env.WSL_DISTRO_NAME?.trim().toLowerCase()
  if (!servesLocalWslMigrationSource(env, platform) || distro !== source.distro.toLowerCase()) {
    throw new Error(MURCOTTD_MIGRATION_SOURCE_NOT_THIS_HOST)
  }
  // Re-registering a distro reuses its name, not its files; require its registry ID when supplied.
  const guid = env[MURCOTTD_WSL_DISTRO_GUID_ENV]?.trim().toLowerCase()
  if (source.distroGuid !== undefined && guid !== source.distroGuid.toLowerCase()) {
    throw new Error(MURCOTTD_MIGRATION_SOURCE_NOT_THIS_HOST)
  }
}
