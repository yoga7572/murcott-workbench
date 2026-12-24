/** Desktop main publishes managed-server actions for runtime RPC; headless hosts without a registry advertise none. */
import type {
  MurcottdManagedPastLiveTerminals,
  MurcottdManagedCancelStopResult,
  MurcottdManagedDeployResult,
  MurcottdManagedForgetResult,
  MurcottdManagedRecoveryResult,
  MurcottdManagedRollbackResult,
  MurcottdManagedRuntimeStatus,
  MurcottdManagedStopResult
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'

export type ManagedServerActions = {
  /** `terminalCensus: false` reports terminals as uncounted instead of asking the server. */
  status: (
    selector: string,
    options?: { terminalCensus?: boolean }
  ) => Promise<MurcottdManagedRuntimeStatus>
  update: (
    selector: string,
    force: boolean,
    pastLiveTerminals?: MurcottdManagedPastLiveTerminals,
    /** With force, accepts that terminals murcottd runs itself end when the census cannot count them. */
    endInProcessTerminals?: boolean
  ) => Promise<MurcottdManagedDeployResult>
  rollback: (selector: string) => Promise<MurcottdManagedRollbackResult>
  /** `acceptChangedState` restores the snapshot over state a rejected build changed. */
  recover: (
    selector: string,
    acceptChangedState?: boolean
  ) => Promise<MurcottdManagedRecoveryResult>
  stop: (selector: string) => Promise<MurcottdManagedStopResult>
  cancelStop: (selector: string) => Promise<MurcottdManagedCancelStopResult>
  forget: (selector: string) => Promise<MurcottdManagedForgetResult>
  /** Forget only while another saved entry still manages the same server. */
  forgetRedundant: (selector: string) => Promise<MurcottdManagedForgetResult>
}

let registered: ManagedServerActions | null = null

export function registerManagedServerActions(actions: ManagedServerActions | null): void {
  registered = actions
}

export function getManagedServerActions(): ManagedServerActions | null {
  return registered
}
