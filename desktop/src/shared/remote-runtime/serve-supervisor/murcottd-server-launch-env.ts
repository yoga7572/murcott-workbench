import { MURCOTTD_IDLE_TIMEOUT_ENV } from '../murcottd-lifecycle/murcottd-idle-exit-env'
import { MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV } from './murcottd-managed-launch-env'

/** WSL-host launch marker; SSH guests and WSLg retain their original PATH. */
export const MURCOTTD_WSL_HOST_ENV = 'MURCOTT_WSL_MURCOTTD_HOST'

/** Desktop-provided registry ID; guests cannot read it themselves. */
export const MURCOTTD_WSL_DISTRO_GUID_ENV = 'MURCOTT_WSL_DISTRO_GUID'

/** The AppImage file `murcott-shell serve` runs from: murcottd's slot has no Electron, so its browser helper launches this. */
export const MURCOTT_SERVE_APPIMAGE_ENV = 'MURCOTT_SERVE_APPIMAGE'

/**
 * What a client puts in a server's launch env. A user's own `murcottd` started from one of the
 * server's shells is not that server, so every pane scrubs these.
 */
export const MURCOTTD_SERVER_LAUNCH_ENV_KEYS = [
  // Not client-managed.
  MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV,
  // Keeps the default idle window.
  MURCOTTD_IDLE_TIMEOUT_ENV,
  // Not a WSL host: no migration capabilities, no /mnt/c refusal, no account-push wait.
  MURCOTTD_WSL_HOST_ENV,
  MURCOTTD_WSL_DISTRO_GUID_ENV,
  // A user's own murcottd must look up its own installed app.
  MURCOTT_SERVE_APPIMAGE_ENV
] as const
