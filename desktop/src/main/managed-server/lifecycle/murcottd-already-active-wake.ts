import { murcottdRecoveryRefusalError } from '../activation/murcottd-launch-blocked'
import {
  MurcottdCrashLoopError,
  wakeManagedMurcottdUnlessCrashLooping
} from './murcottd-managed-crash-loop'
import { wakeStoppedManagedMurcottd } from './murcottd-managed-wake'
import type { MurcottdSlotOptions } from '../activation/murcottd-recovery-slot'
import { refreshManagedMurcottdSshAuthSock } from '../install/murcottd-ssh-auth-sock'

/** Already-active deploys launch nothing; wake that slot only on proven exit, including after reboot. Return whether it was started. */
export async function wakeAlreadyActiveMurcottd(
  options: MurcottdSlotOptions,
  /** SSH-managed hosts share the crash-loop brake with every other automatic wake. */
  managed?: { environmentId: string; hostLabel: string }
): Promise<boolean> {
  const wake = managed
    ? await wakeManagedMurcottdUnlessCrashLooping(managed.environmentId, managed.hostLabel, options)
    : await wakeStoppedManagedMurcottd(options)
  if (wake.outcome === 'crash-loop') {
    throw new MurcottdCrashLoopError(wake.detail)
  }
  if (wake.outcome === 'recovery-refused') {
    throw murcottdRecoveryRefusalError(wake)
  }
  if (wake.outcome === 'serving') {
    await refreshManagedMurcottdSshAuthSock({
      connection: options.conn,
      host: options.host,
      userDataDir: options.userDataDir,
      signal: options.signal
    })
  }
  return wake.outcome === 'started'
}
