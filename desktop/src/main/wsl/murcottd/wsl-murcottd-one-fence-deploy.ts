/**
 * A same-version WSL connect takes one activation fence instead of two: the deploy confirms the
 * slot is installed and skips its own fence, then the wake's fence re-reads the record and starts
 * the slot if it stopped. A fence the snapshot saw held, another version active by then, or a busy
 * fence all run the full deploy and wake, as before.
 */
import { murcottdRecoveryRefusalError } from '../../managed-server/activation/murcottd-launch-blocked'
import type { MurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record'
import { wakeExpectedMurcottdUnderOneFence } from '../../managed-server/lifecycle/murcottd-managed-wake'
import type {
  MurcottdDeployOptions,
  MurcottdDeployResult
} from '../../managed-server/install/murcottd-remote-deploy'
import type { MurcottdSlotOptions } from '../../managed-server/activation/murcottd-recovery-slot'

type DeployExtra = Pick<MurcottdDeployOptions, 'preRead' | 'sameVersionFencedByCaller'>

export async function deployWslMurcottdWithOneFence(
  slot: MurcottdSlotOptions,
  deploy: (extra: DeployExtra) => Promise<MurcottdDeployResult>,
  hinted: { preRead?: { record: MurcottdActivationRecord; fenceOpen: boolean } }
): Promise<{ deployed: MurcottdDeployResult; woken: boolean }> {
  if (!hinted.preRead?.fenceOpen) {
    return { deployed: await deploy(hinted), woken: false }
  }
  const first = await deploy({ ...hinted, sameVersionFencedByCaller: true })
  if (first.outcome !== 'already-active') {
    return { deployed: first, woken: false }
  }
  const wake = await wakeExpectedMurcottdUnderOneFence(slot, first.fullVersion)
  if (wake.outcome === 'replan' || wake.outcome === 'fenced') {
    // The host moved since the snapshot, so this deploy takes no hints.
    return { deployed: await deploy({}), woken: false }
  }
  if (wake.outcome === 'recovery-refused') {
    throw murcottdRecoveryRefusalError(wake)
  }
  return { deployed: first, woken: true }
}
