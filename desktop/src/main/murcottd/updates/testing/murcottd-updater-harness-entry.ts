// Proof-rig entry only, never built into a release: the server entry plus the updater wiring that
// production startup does not have yet. P12 moves this registration into the real entry.
import process from 'node:process'
import { MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../../shared/remote-runtime/serve-supervisor/murcottd-managed-launch-env'
import { resolveUserDataPath } from '../../host-runtime/murcottd-app-paths'
import { setMurcottdBeforeStartHook } from '../../serve-startup/murcottd-command-startup'
import { configureMurcottdRemoteUpdaterForLaunch } from '../murcottd-remote-updater-eligibility'

setMurcottdBeforeStartHook((launch) =>
  configureMurcottdRemoteUpdaterForLaunch(
    {
      platform: process.platform,
      arch: process.arch,
      supervisorOwned: launch.supervisorOwned,
      managed: Boolean(process.env[MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV])
    },
    {
      userDataPath: resolveUserDataPath(),
      installRoot: launch.installRoot,
      getShutdownTrigger: launch.getShutdownTrigger
    }
  )
)
// After the registration: the entry starts the server as it loads.
void import('../../main')
