import type { MurcottdManagedDeferral } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import type { MurcottdActivationRecord } from '../activation/murcottd-activation-record'

type RecordedDeferral = MurcottdManagedDeferral & { deferredAt: string }

/** Which activation a host is on: a version alone repeats when a host moves away and back. */
export type MurcottdIncumbent = Pick<MurcottdActivationRecord, 'active' | 'activatedAt'>

type StoredDeferral = RecordedDeferral & {
  /** The host's activation when the deferral was recorded. */
  incumbentAtDeferral: MurcottdIncumbent
}

const deferrals = new Map<string, StoredDeferral>()

export function recordManagedMurcottdUpdateDeferral(
  environmentId: string,
  deferral: MurcottdManagedDeferral,
  incumbent: MurcottdIncumbent,
  now = new Date()
): void {
  deferrals.set(environmentId, {
    ...deferral,
    deferredAt: now.toISOString(),
    incumbentAtDeferral: { active: incumbent.active, activatedAt: incumbent.activatedAt }
  })
}

export function clearManagedMurcottdUpdateDeferral(environmentId: string): void {
  deferrals.delete(environmentId)
}

/** Forget a deferral once the host's activation moves, since it described a host state that is gone
 *  (builds of one release differ only by an unorderable content hash, #38400), or once its candidate
 *  is the build the host runs, since nothing is left to update. */
export function currentManagedMurcottdUpdateDeferral(
  environmentId: string,
  incumbent: MurcottdIncumbent
): RecordedDeferral | null {
  const stored = deferrals.get(environmentId)
  if (!stored) {
    return null
  }
  const { incumbentAtDeferral, ...deferral } = stored
  if (
    incumbent.active === deferral.candidateVersion ||
    incumbentAtDeferral.active !== incumbent.active ||
    incumbentAtDeferral.activatedAt !== incumbent.activatedAt
  ) {
    clearManagedMurcottdUpdateDeferral(environmentId)
    return null
  }
  return deferral
}
