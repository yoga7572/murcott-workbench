import { startMurcottd } from '../host-runtime/murcottd-entry'
import process from 'node:process'
import { MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/murcottd-managed-launch-env'
import { MURCOTT_SERVE_SUPERVISED_ENV } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { resolveMurcottdInstallRoot, resolveUserDataPath } from '../host-runtime/murcottd-app-paths'
import { configureMurcottdRemoteUpdaterForLaunch } from '../updates/murcottd-remote-updater-eligibility'
import { MURCOTTD_USAGE, parseArgs } from './murcottd-command-arguments'
import {
  installMurcottdShutdownSignals,
  type MurcottdShutdownTrigger
} from '../host-lifecycle/murcottd-lifecycle'
import { installMurcottdProcessErrorGuards } from '../host-lifecycle/murcottd-process-error-guards'
import { installMurcottdStopRequestListeners } from '../host-lifecycle/managed-stop/murcottd-stop-request-listener'
import { prepareMurcottdManagedStop } from '../host-lifecycle/managed-stop/murcottd-managed-stop-admission'
import { MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS } from '../host-lifecycle/managed-stop/murcottd-stop-deadlines'
import { stopMurcottdAfterStartup } from '../host-lifecycle/murcottd-stop-after-startup'
import { takeMurcottdSupervisorChannel } from '../host-lifecycle/murcottd-supervisor-channel'
import { bindMurcottdIdleShutdown } from '../host-lifecycle/idle-exit/murcottd-managed-idle-exit-host'

export type MurcottdLaunch = {
  /** A supervisor that performs cutovers holds this server's IPC channel. */
  supervisorOwned: boolean
  installRoot: string
  getShutdownTrigger: () => MurcottdShutdownTrigger | null
}

const defaultBeforeStart = (launch: MurcottdLaunch): Promise<unknown> =>
  configureMurcottdRemoteUpdaterForLaunch(
    {
      platform: process.platform,
      arch: process.arch,
      supervisorOwned: launch.supervisorOwned,
      supervised: process.env[MURCOTT_SERVE_SUPERVISED_ENV] === '1',
      managed: Boolean(process.env[MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV])
    },
    {
      userDataPath: resolveUserDataPath(),
      installRoot: launch.installRoot,
      getShutdownTrigger: launch.getShutdownTrigger
    }
  )

let beforeStart: ((launch: MurcottdLaunch) => Promise<unknown>) | null = defaultBeforeStart

/** Runs once before the runtime starts, so RPC never serves without it. */
export function setMurcottdBeforeStartHook(hook: typeof beforeStart): void {
  beforeStart = hook
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  const options = parseArgs(argv)
  if (options.help) {
    console.log(MURCOTTD_USAGE)
    return
  }
  // A supervised child must be stoppable by its supervisor before it can take the profile.
  const supervisor = takeMurcottdSupervisorChannel()
  if (supervisor.owned && !process.connected) {
    console.error('murcottd: the supervisor is already gone; not starting')
    process.exit(1)
  }
  await supervisor.armed().catch((error: unknown) => {
    console.error(`murcottd: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  })
  const installRoot = resolveMurcottdInstallRoot()
  let shutdownTrigger: MurcottdShutdownTrigger | null = null
  await beforeStart?.({
    supervisorOwned: supervisor.owned,
    installRoot,
    getShutdownTrigger: () => shutdownTrigger
  }).catch((error: unknown) => {
    console.warn('[murcottd] A launch hook failed; starting without it', error)
  })
  // Fire-and-forget startup work can reject before its first await completes.
  installMurcottdProcessErrorGuards(() => shutdownTrigger)
  const startup = startMurcottd(options)
  const requestShutdown = installMurcottdShutdownSignals(() => stopMurcottdAfterStartup(startup))
  shutdownTrigger = requestShutdown
  const handle = await startup
  // Stop requests must name the runtime/instance established by startup.
  installMurcottdStopRequestListeners(
    (managedStop) =>
      requestShutdown(
        'stop request',
        undefined,
        0,
        managedStop
          ? {
              run: (signal) =>
                prepareMurcottdManagedStop(managedStop, undefined, undefined, undefined, signal),
              deadlineMs: MURCOTTD_MANAGED_STOP_PREPARE_DEADLINE_MS
            }
          : undefined
      ),
    {
      installRoot,
      managedStop: handle.managedStop
    }
  )
  bindMurcottdIdleShutdown(requestShutdown)
}
