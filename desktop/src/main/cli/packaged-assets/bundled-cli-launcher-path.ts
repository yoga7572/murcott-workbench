import { join } from 'node:path'

// Why `murcott-shell-ide` on Linux: GNOME Murcott ships /usr/bin/murcott-shell, so the CLI never claims that name.
export const LINUX_CLI_COMMAND_NAME = 'murcott-shell-ide'

// Keep path-only callers independent of cli-installer's Electron dependency.
export function getBundledLauncherPath(
  platform: NodeJS.Platform,
  resourcesPath: string
): string | null {
  if (platform === 'darwin') {
    return join(resourcesPath, 'bin', 'murcott-shell')
  }
  if (platform === 'linux') {
    return join(resourcesPath, 'bin', LINUX_CLI_COMMAND_NAME)
  }
  if (platform === 'win32') {
    return join(resourcesPath, 'bin', 'murcott-shell.exe')
  }
  return null
}
