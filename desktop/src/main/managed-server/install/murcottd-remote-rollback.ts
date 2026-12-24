// Rollback restores a pre-activation snapshot: older builds may not understand newer state.
// Stop, rescue, restore, then launch; the rescue and fenced journal allow recovery of interrupted steps.
import { logMurcottdActivationOutcome } from '../activation/murcottd-activation-outcome-log'
import type { MurcottdHostTransport } from './murcottd-host-transport'
import type { MurcottdActivationRecord } from '../activation/murcottd-activation-record'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { MurcottdActivationVerdict } from '../activation/murcottd-activation-gate'
import type { MurcottdDaemonProtocolFacts } from '../activation/murcottd-daemon-protocol-crossing'
import { readMurcottdActivationRecord } from '../activation/murcottd-activation-record-store'
import { sameMurcottdActivationRecord } from '../activation/murcottd-activation-transaction'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  resolveMurcottdActivationReadinessTimeout,
  withMurcottdActivationLock
} from '../activation/murcottd-activation-lock'
import { murcottdActivationFenceRefusal } from '../activation/murcottd-activation-fence-hold'
import { MURCOTTD_STARTUP_READINESS_TIMEOUT_MS } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-profile-preflight'
import { rollbackMurcottdLocked } from '../lifecycle/murcottd-rollback-transition'

export type MurcottdRollbackOptions = {
  conn: MurcottdHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  record: MurcottdActivationRecord
  nodePath: string
  userDataDir: string
  bindHost: string
  port: number
  census: MurcottdTerminalCensus
  /** Close terminal admission, then recount under the host lock; any failure is unverifiable. */
  recountCensus: (admissionFenceId?: string) => Promise<MurcottdTerminalCensus>
  /** Reopen admission if rollback leaves the incumbent serving. */
  releaseIncumbentAdmission: (admissionFenceId?: string) => Promise<void>
  /** Expected hash from the client's copy of the rollback target. */
  targetBuildHash: string
  /** Protocol facts from the same target bytes. */
  targetDaemonProtocol: MurcottdDaemonProtocolFacts
  readinessTimeoutMs?: number
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  signal?: AbortSignal
}

export type MurcottdRollbackResult =
  | {
      outcome: 'rolled-back'
      target: string
      discarded: string[]
      verdict: MurcottdActivationVerdict
    }
  | { outcome: 'refused'; code: string; reason: string }
  | { outcome: 'failed'; code: string; reason: string }

export async function rollbackMurcottd(
  input: MurcottdRollbackOptions
): Promise<MurcottdRollbackResult> {
  const options = {
    ...input,
    readinessTimeoutMs: resolveMurcottdActivationReadinessTimeout(
      input.readinessTimeoutMs,
      MURCOTTD_STARTUP_READINESS_TIMEOUT_MS
    )
  }
  return logMurcottdActivationOutcome(
    `rollback to ${options.record.previous ?? 'none'}`,
    () =>
      withMurcottdActivationLock(
        options,
        async (lock) => {
          if (
            !sameMurcottdActivationRecord(
              await readMurcottdActivationRecord(options),
              options.record
            )
          ) {
            return {
              outcome: 'refused',
              code: 'murcottd_rollback_record_changed',
              reason:
                'The host activation record changed while this rollback was waiting. Refresh the ' +
                'host state and review the new rollback target before trying again.'
            }
          }
          return rollbackMurcottdLocked(options, lock)
        },
        async () => {
          const { code, reason } = await murcottdActivationFenceRefusal(options, 'rollback')
          return { outcome: 'refused', code, reason }
        }
      ),
    ['rolled-back']
  )
}
