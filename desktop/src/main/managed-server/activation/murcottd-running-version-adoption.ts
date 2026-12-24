/** Pair with an already-running foreign build before considering update; an unpaired first deploy cannot census its terminals. */
import { murcottdRecoveryRefusalError } from './murcottd-launch-blocked'
import type { ServeReadiness } from '../../server/serve-readiness'
import type { MurcottdManagedDeferral } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { murcottdActivationFenceRefusal } from './murcottd-activation-fence-hold'
import {
  MurcottdActiveReadinessError,
  probeActiveMurcottdReadiness
} from './murcottd-active-readiness'
import type { MurcottdActivationRecord } from './murcottd-activation-record'
import { readMurcottdActivationRecord } from './murcottd-activation-record-store'
import { wakeStoppedManagedMurcottd } from '../lifecycle/murcottd-managed-wake'
import { refreshManagedMurcottdSshAuthSock } from '../install/murcottd-ssh-auth-sock'
import { resolveMurcottdSlotIdentity, type MurcottdSlotOptions } from './murcottd-recovery-slot'

export type MurcottdRunningAdoption = {
  version: string
  readiness: ServeReadiness
  /** Reads the adopted slot's readiness again, e.g. after it rebinds its port. */
  reprobe: () => Promise<ServeReadiness>
}

/** No foreign activation returns null for normal deploy. A held peer fence defers: deploying without pairing would only fail census (#28833). */
export async function adoptRunningMurcottdVersion(
  slot: MurcottdSlotOptions,
  record: MurcottdActivationRecord,
  localVersion: string,
  retryClearedFence = true
): Promise<MurcottdRunningAdoption | MurcottdManagedDeferral | null> {
  if (!record.active || record.active === localVersion) {
    return null
  }
  // Wake only on proven server exit; idle stops leave daemon terminals alive.
  const wake = await wakeStoppedManagedMurcottd(slot)
  switch (wake.outcome) {
    // Another desktop stopped it meanwhile; the deploy's own gates decide.
    case 'not-activated':
      return null
    case 'fenced': {
      // E.g. another desktop starting it after a reboot; a later connect pairs with it.
      const { cleared, ...refusal } = await murcottdActivationFenceRefusal(slot, 'server start')
      if (cleared && retryClearedFence) {
        return adoptRunningMurcottdVersion(slot, record, localVersion, false)
      }
      return { outcome: 'deferred', candidateVersion: localVersion, ...refusal, forceable: false }
    }
    case 'unverifiable':
      throw new MurcottdActiveReadinessError(
        'unverifiable',
        `Murcott ${record.active} runs this host's server, but its process state is unverifiable, ` +
          'so it was left as it is. Try connecting again.'
      )
    case 'recovery-refused':
      throw murcottdRecoveryRefusalError(wake)
    case 'serving':
      await refreshManagedMurcottdSshAuthSock({
        connection: slot.conn,
        host: slot.host,
        userDataDir: slot.userDataDir,
        signal: slot.signal
      })
      break
    case 'started':
      break
  }
  // Re-read activation because wake follows peer changes to the current record.
  const active = (await readMurcottdActivationRecord(slot)).active
  if (!active || active === localVersion) {
    return null
  }
  const identity = await resolveMurcottdSlotIdentity(slot, active)
  const reprobe = () =>
    probeActiveMurcottdReadiness(
      { ...slot, remoteInstallDir: identity.remoteDir },
      { buildHash: identity.buildHash, fullVersion: identity.version }
    )
  return { version: active, readiness: await reprobe(), reprobe }
}
