/** Retry live fences later, clear abandoned bare fences, and require recovery for interrupted journaled state. */
import {
  murcottdActivationFenceExists,
  withStaleMurcottdActivationRecoveryLock,
  type MurcottdActivationLockOptions
} from './murcottd-activation-lock'
import { readMurcottdActivationTransaction } from './murcottd-activation-transaction-store'
import { murcottdActivationFenceLockDir } from './murcottd-activation-transaction'
import { isRelayInstallLockStale } from '../install/remote-install-lock'
import { findExitedOwnLockToken } from './murcottd-exited-own-lock'
import { murcottdRemoteBaseDir } from '../install/murcottd-remote-windows-node'

export const MURCOTTD_ACTIVATION_FENCE_BUSY_CODE = 'murcottd_activation_fence_busy'
const MURCOTTD_ACTIVATION_RECOVERY_REQUIRED_CODE = 'murcottd_activation_recovery_required'

type MurcottdActivationFenceRefusal = {
  code: string
  reason: string
  /** Bare stale fence cleared; the caller may retry immediately. */
  cleared?: true
}

export async function murcottdActivationFenceRefusal(
  options: MurcottdActivationLockOptions,
  attempt: string
): Promise<MurcottdActivationFenceRefusal> {
  const lockDir = murcottdActivationFenceLockDir(options.host, options.remoteHome)
  const journal = (await readMurcottdActivationTransaction(options).catch(() => null)) !== null
  const baseDir = murcottdRemoteBaseDir(options.host, options.remoteHome)
  const stale =
    (await findExitedOwnLockToken(options, lockDir, { baseDir, guardsStateMutation: true })) !==
      null || (await isRelayInstallLockStale(options.conn, lockDir, options.host))
  if (stale && !journal && (await clearAbandonedFence(options))) {
    return {
      code: MURCOTTD_ACTIVATION_FENCE_BUSY_CODE,
      reason: `An abandoned fence held this host and was cleared; the ${attempt} is retried.`,
      cleared: true
    }
  }
  const stuck =
    stale || (journal && !(await murcottdActivationFenceExists(options).catch(() => true)))
  return stuck
    ? {
        code: MURCOTTD_ACTIVATION_RECOVERY_REQUIRED_CODE,
        reason: `An interrupted update or stop holds this host, so the ${attempt} did not start. Recover it first.`
      }
    : {
        code: MURCOTTD_ACTIVATION_FENCE_BUSY_CODE,
        reason: `Another run is changing this host’s Murcott server, so the ${attempt} did not start. It is retried on a later connect.`
      }
}

/** Drop a stale fence only after rechecking under takeover that no journal appeared. */
async function clearAbandonedFence(options: MurcottdActivationLockOptions): Promise<boolean> {
  try {
    return await withStaleMurcottdActivationRecoveryLock(options, async (lock) => {
      if (await readMurcottdActivationTransaction(options)) {
        lock.retain()
        return false
      }
      return true
    })
  } catch {
    // Failed takeover leaves the fence intact for normal refusal classification.
    return false
  }
}
