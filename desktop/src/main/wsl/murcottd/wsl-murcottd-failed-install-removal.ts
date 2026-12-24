/** A slot this connect uploaded whose candidate then failed its start check is deleted, so the next connect re-uploads it instead of relaunching the same broken bytes. */
import { readMurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record-store'
import { murcottdGcPinnedDirNames } from '../../managed-server/activation/murcottd-activation-record'
import {
  probeMurcottdSlotReadiness,
  provenLiveDaemonVersion
} from '../../managed-server/lifecycle/murcottd-managed-version-gc'
import { withMurcottdActivationLock } from '../../managed-server/activation/murcottd-activation-lock'
import { removeRemoteInstallVersionDir } from '../../managed-server/install/remote-install-gc'
import {
  MURCOTTD_INSTALL_MODEL,
  remoteInstallDirName
} from '../../managed-server/install/remote-install-model'
import { readMurcottdGcTransactionPins } from '../../managed-server/activation/murcottd-gc-transaction-pins'
import {
  murcottdSlotDir,
  type MurcottdSlotOptions
} from '../../managed-server/activation/murcottd-recovery-slot'
import type { MurcottdDeployResult } from '../../managed-server/install/murcottd-remote-deploy'
import { isWslMurcottdSlotInUse } from './wsl-murcottd-slot-process-probe'

export async function removeFailedFreshWslMurcottdInstall(
  slot: MurcottdSlotOptions,
  deployed: MurcottdDeployResult
): Promise<void> {
  if (
    deployed.outcome !== 'installed-not-activated' ||
    !deployed.startCheckFailed ||
    !deployed.freshlyInstalled
  ) {
    return
  }
  const version = deployed.fullVersion
  try {
    // Under the activation fence, so no activator can preflight or launch this slot meanwhile.
    const outcome = await withMurcottdActivationLock(
      slot,
      async () => {
        if (!(await mayRemove(slot, version))) {
          return 'pinned'
        }
        const removed = await removeRemoteInstallVersionDir(
          slot.conn,
          MURCOTTD_INSTALL_MODEL,
          murcottdSlotDir(slot, version),
          slot.host,
          { isDirLive: (dir) => isWslMurcottdSlotInUse(slot, dir) }
        )
        return removed ? 'removed' : 'in-use'
      },
      () => 'fenced'
    )
    console.warn(
      outcome === 'removed'
        ? `[wsl-murcottd] Removed murcottd ${version}, which failed its start check after install.`
        : `[wsl-murcottd] Kept failed murcottd ${version} (${outcome}): it may still be in use.`
    )
  } catch (error) {
    // The connect already failed; a cleanup error must not replace its reason.
    console.warn(`[wsl-murcottd] Could not remove failed murcottd ${version}:`, error)
  }
}

/** The GC's pins: active, rollback target, the active daemon's build and any journaled slot. */
async function mayRemove(slot: MurcottdSlotOptions, version: string): Promise<boolean> {
  const dirName = remoteInstallDirName(MURCOTTD_INSTALL_MODEL, version)
  const record = await readMurcottdActivationRecord(slot)
  // Nothing active serves terminals; a daemon the rejected candidate left here is caught by the process probe.
  const liveDaemonVersion = record.active
    ? provenLiveDaemonVersion(await probeMurcottdSlotReadiness(slot, record.active))
    : null
  if (liveDaemonVersion === undefined) {
    return false
  }
  if (murcottdGcPinnedDirNames(record, liveDaemonVersion).includes(dirName)) {
    return false
  }
  const transaction = await readMurcottdGcTransactionPins(slot, { callerHoldsFence: true })
  return transaction.state === 'pinned' && !transaction.dirNames.includes(dirName)
}
