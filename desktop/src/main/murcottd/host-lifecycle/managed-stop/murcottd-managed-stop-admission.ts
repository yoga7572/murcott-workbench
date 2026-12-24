import type { MurcottdManagedStopRequest } from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import { persistMurcottdDaemonRetirementRecord } from './murcottd-completed-stop-receipt'
import type { MurcottdDaemonRetirement } from '../../daemon/murcottd-daemon-retirement'
import { stopMurcottdAutomationScheduler } from '../../host-runtime/murcottd-automations'
import { holdMurcottdTerminalAdmissionUntilExit } from './murcottd-stop-terminal-admission'
import { markHostShuttingDown } from '../../../startup/quit/host-shutdown-state'

// Keep daemon imports lazy so entry loading cannot initialize native code.
async function retireLazily(signal?: AbortSignal): Promise<MurcottdDaemonRetirement> {
  const { retireMurcottdDaemonIfIdle } = await import('../../daemon/murcottd-daemon-retirement')
  return retireMurcottdDaemonIfIdle(signal ? { signal } : {})
}

/** Record managed-stop outcomes without vetoing the stop. */
export async function prepareMurcottdManagedStop(
  request: MurcottdManagedStopRequest,
  retire: (signal?: AbortSignal) => Promise<MurcottdDaemonRetirement> = retireLazily,
  stopAutomations: () => void = stopMurcottdAutomationScheduler,
  holdTerminalAdmission: () => void = holdMurcottdTerminalAdmissionUntilExit,
  signal?: AbortSignal
): Promise<void> {
  // Shutting down from here, before the drain, so nothing gated on it starts during retirement.
  markHostShuttingDown()
  // Fence spawns before potentially slow daemon retirement.
  holdTerminalAdmission()
  // Stop dispatch before census so new runs cannot race shutdown.
  stopAutomations()
  if (!request.retireIdleDaemon || signal?.aborted) {
    return
  }
  const outcome = await retire(signal).catch((error: unknown): MurcottdDaemonRetirement => ({
    retirement: 'unverifiable',
    liveSessions: null,
    reason: `Retirement failed: ${error instanceof Error ? error.message : String(error)}`
  }))
  // Late completion after the bounded prepare budget elapsed must not write stale receipts.
  if (signal?.aborted) {
    return
  }
  try {
    persistMurcottdDaemonRetirementRecord(request, outcome)
  } catch (error) {
    // Missing retirement records remain unverifiable to the completion reader.
    console.error('[murcottd] could not record daemon retirement:', error)
  }
}
