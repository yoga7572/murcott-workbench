import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'

export function resolveProviderExecPath(platform: NodeJS.Platform = process.platform): string {
  const app = getAppEnvironment()
  if (!app.isPackaged()) {
    return join(
      app.getAppPath(),
      'native/provider-exec/.build',
      `${platform}-${process.arch}`,
      'murcott-provider-exec'
    )
  }
  if (process.resourcesPath) {
    return platform === 'darwin'
      ? join(process.resourcesPath, '..', 'MacOS', 'murcott-provider-exec')
      : packagedLinuxProviderExecPath()
  }
  return join(app.getAppPath(), 'bin', 'murcott-provider-exec')
}

/** Needs no AppEnvironment, so it also works during preflight in a packaged Linux build. */
export function packagedLinuxProviderExecPath(): string {
  return join(process.resourcesPath, 'bin', 'murcott-provider-exec')
}
