/** Share murcottd's profile lock to prevent concurrent desktop/serve writers; Electron's own instance lock cannot fence plain Node. */
import {
  ownProfileIndexInThisProcess,
  releaseProfileIndexInThisProcess
} from '../../murcott-profiles/profile-index-store'
import { acquireMurcottdInstanceLock } from '../../murcottd/instance-lock/murcottd-instance-lock'
import type { MurcottdInstanceLock } from '../../murcottd/instance-lock/murcottd-instance-lock-hold'
import { MurcottdInstanceLockError } from '../../murcottd/instance-lock/murcottd-data-root-privacy'
import {
  writeStartupDiagnosticLine,
  type StartupDiagnosticSink
} from '../diagnostics/startup-diagnostics'

export type DesktopProfileLockResult =
  | { state: 'acquired'; lock: MurcottdInstanceLock }
  | { state: 'held'; message: string }
  /** Unrelated lock failures preserve legacy desktop startup. */
  | { state: 'unavailable' }

export function acquireDesktopProfileInstanceLock(
  userDataPath: string,
  acquire: typeof acquireMurcottdInstanceLock = acquireMurcottdInstanceLock,
  write?: StartupDiagnosticSink
): DesktopProfileLockResult {
  try {
    const lock = acquire(userDataPath, {
      role: 'desktop',
      onExclusivityLost: releaseProfileIndexInThisProcess
    })
    // Best effort: a lock left by a dead pid is reclaimed on the next start anyway.
    process.once('exit', () => lock.release())
    ownProfileIndexInThisProcess(userDataPath)
    return { state: 'acquired', lock }
  } catch (error) {
    // A holder this machine cannot judge may still be running: refusing keeps one writer.
    if (
      error instanceof MurcottdInstanceLockError &&
      (error.code === 'murcottd_instance_lock_held' ||
        error.code === 'murcottd_instance_lock_holder_unverifiable')
    ) {
      writeStartupDiagnosticLine(`[single-instance] ${error.message}`, write)
      return { state: 'held', message: error.message }
    }
    // Only live or unverifiable holders block startup; unrelated acquisition errors preserve legacy behavior.
    console.warn('[single-instance] Could not take the shared profile lock:', error)
    return { state: 'unavailable' }
  }
}
