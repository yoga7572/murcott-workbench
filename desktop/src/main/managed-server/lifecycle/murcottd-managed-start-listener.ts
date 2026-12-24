import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { MurcottdManagedServing } from './murcottd-managed-serving'

// Kept apart from murcottd-managed-serving so boot can install it without loading the managed stack.
export type ManagedMurcottdStartListener = {
  starting: (target: SshTarget) => void
  /** Unverifiable results include the reason and log tail. */
  settled: (target: SshTarget, environmentId: string, serving: MurcottdManagedServing) => void
}

let startListener: ManagedMurcottdStartListener | null = null

export function setManagedMurcottdStartListener(
  listener: ManagedMurcottdStartListener | null
): void {
  startListener = listener
}

export function getManagedMurcottdStartListener(): ManagedMurcottdStartListener | null {
  return startListener
}
