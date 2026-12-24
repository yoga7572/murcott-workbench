import {
  TerminalUpdateAdmissionClosedError,
  type TerminalUpdateAdmission
} from '../../../runtime/terminal/stop/terminal-update-admission'
import type { MurcottdManagedStopRequest } from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'

let runningTerminalAdmission: TerminalUpdateAdmission | null = null
// Shutdown can begin before the runtime binds terminal admission.
let stopBegan = false

export function bindMurcottdStopTerminalAdmission(admission: TerminalUpdateAdmission): void {
  runningTerminalAdmission = admission
  if (stopBegan) {
    admission.holdUntilExit()
  }
}

export function holdMurcottdTerminalAdmissionUntilExit(): void {
  stopBegan = true
  runningTerminalAdmission?.holdUntilExit()
}

/** The runtime's bound terminal admission gate; null before the runtime binds it. */
export function getMurcottdStopTerminalAdmission(): TerminalUpdateAdmission | null {
  return runningTerminalAdmission
}

export function murcottdProviderSpawnAdmission(): (() => Promise<() => void>) | undefined {
  return runningTerminalAdmission || stopBegan ? admitMurcottdProviderRelaySpawn : undefined
}

export async function admitMurcottdProviderRelaySpawn(): Promise<() => void> {
  if (stopBegan || !runningTerminalAdmission) {
    throw new TerminalUpdateAdmissionClosedError()
  }
  return (await runningTerminalAdmission.admit(undefined)).release
}

export function ownsMurcottdStopAdmissionFence(request: MurcottdManagedStopRequest): boolean {
  return (
    request.admissionDeadline === undefined ||
    runningTerminalAdmission?.ownsFence(request.transactionId, request.admissionDeadline) === true
  )
}
