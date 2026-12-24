import { MURCOTTD_WSL_HOST_ENV } from '../../../../../shared/remote-runtime/serve-supervisor/murcottd-server-launch-env'

/** Runtime children live only on an murcottd a Windows desktop launched in its own WSL distro: it
 *  sets the WSL host marker, and WSL sets the distro variables (env only, never a blocking probe). */
export function hostsRuntimeChildren(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): boolean {
  return (
    platform === 'linux' &&
    env[MURCOTTD_WSL_HOST_ENV] === '1' &&
    Boolean(env.WSL_DISTRO_NAME?.trim() || env.WSL_INTEROP?.trim())
  )
}
