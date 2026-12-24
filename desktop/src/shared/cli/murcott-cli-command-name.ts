import { getAppEnvironment, hasAppEnvironment } from '../app-lifecycle/app-environment'

export function getMurcottCliCommandNameForPlatform(platform: NodeJS.Platform): string {
  if (platform === 'linux') {
    return 'murcott-shell-ide'
  }
  if (platform === 'win32') {
    return 'murcott-shell.cmd'
  }
  return 'murcott-shell'
}

/** The GNOME-conflict `murcott-shell-ide` rename is desktop-only: SSH relays and headless Murcott servers put plain `murcott-shell` on PATH. */
export function skipsLinuxMurcottCliRename(isRemote: boolean | undefined): boolean {
  if (isRemote) {
    return true
  }
  // Only a headless server publishes its own launcher; Windows ones (WSL launches) keep the rename.
  const launcher = hasAppEnvironment() ? getAppEnvironment().getCliLauncherPath?.() : null
  return launcher?.endsWith('/murcott') ?? false
}
