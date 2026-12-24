// Detached terminal daemons must outlive murcottd; shutting them down here would kill terminals on restart.
import {
  disconnectDaemon,
  daemonOwnsFreshPersistentPtys,
  readDaemonPidRecord
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { initDaemonPtyProvider } from '../../daemon/providers/lifecycle/daemon-provider-init'
import { WINDOWS_DAEMON_STARTUP_TIMEOUT_MS } from '../../daemon/launch/daemon-launched-child-spawn'
import { resolveTerminalSpawnAdmissionMode } from '../../daemon/admission/terminal-spawn-admission-mode'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  MurcottdTerminalsNotDurableError,
  takeMurcottdServeSupervision
} from '../serve-startup/murcottd-serve-supervision'

type MurcottdDaemonStartup =
  | { state: 'live'; pid: number | null }
  | { state: 'degraded'; reason: string }
  | { state: 'unavailable'; reason: string }

/** Serve without a daemon only when unsupervised; never claim terminal persistence without one. */
export async function startMurcottdDaemon(
  platform: NodeJS.Platform = process.platform
): Promise<MurcottdDaemonStartup> {
  // Taken before the daemon launches so neither it nor its terminals pass it on.
  const supervised = takeMurcottdServeSupervision()
  // Daemons must survive SSH logout; macOS GUI-session retirement would kill their terminals.
  const policy = {
    macosLoginSessionWatch: false,
    spawnAdmission: resolveTerminalSpawnAdmissionMode(),
    // First Windows execution of uploaded Node/conpty may exceed 10 seconds under antivirus.
    ...(platform === 'win32' ? { startupTimeoutMs: WINDOWS_DAEMON_STARTUP_TIMEOUT_MS } : {})
  }
  try {
    await initDaemonPtyProvider(undefined, policy).catch((error: unknown) => {
      // Retry a cold-start miss once: managed activation refuses daemonless candidates.
      console.warn(
        `[murcottd] The terminal daemon did not start (${errorMessage(error)}); retrying`
      )
      return initDaemonPtyProvider(undefined, policy)
    })
  } catch (error) {
    const reason = errorMessage(error)
    if (supervised) {
      throw new MurcottdTerminalsNotDurableError(reason)
    }
    console.error(
      `[murcottd] The terminal daemon did not start: ${reason}\n` +
        '[murcottd] Terminals will run in-process and WILL NOT survive an murcottd restart.'
    )
    return { state: 'unavailable', reason }
  }
  if (!daemonOwnsFreshPersistentPtys()) {
    const reason = 'daemon adopted in degraded mode; fresh terminals run on the local provider'
    console.warn(
      `[murcottd] ${reason}. Existing daemon sessions keep working, but new terminals will not ` +
        'survive an murcottd restart until the daemon is restarted.'
    )
    return { state: 'degraded', reason }
  }
  return { state: 'live', pid: readDaemonPidRecord()?.pid ?? null }
}

/** Disconnect only: shutdown would kill the daemon and its surviving PTYs. */
export async function stopMurcottdDaemon(): Promise<void> {
  await disconnectDaemon()
}
