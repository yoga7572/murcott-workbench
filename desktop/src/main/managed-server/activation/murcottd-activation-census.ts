/** Which census an activation may plan on, and when it asks the candidate which daemons are alive. */
import type { MurcottdDeployOptions } from '../install/murcottd-remote-deploy'
import type { MurcottdActivationRecord } from './murcottd-activation-record'
import { planMurcottdUpdate, type MurcottdUpdateForce } from './murcottd-update-plan'
import {
  isAnsweredMurcottdTerminalCensus,
  type MurcottdTerminalCensus,
  UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import {
  censusNeedsHostDaemonProtocols,
  CURRENT_MURCOTTD_DAEMON_PROTOCOL
} from './murcottd-daemon-protocol-crossing'

export type MurcottdUpdatePlan = ReturnType<typeof planMurcottdUpdate>

export function countedLockedRecord(
  options: Pick<MurcottdDeployOptions, 'censusRecord'>,
  record: MurcottdActivationRecord
): boolean {
  const counted = options.censusRecord
  return (
    !counted || (counted.active === record.active && counted.activatedAt === record.activatedAt)
  )
}

/** A census of another incumbent cannot authorize stopping this one. */
export function censusForLockedRecord(
  options: Pick<MurcottdDeployOptions, 'censusRecord' | 'census'>,
  record: MurcottdActivationRecord
): MurcottdTerminalCensus {
  return countedLockedRecord(options, record)
    ? options.census
    : UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
}

/** Old hosts cannot name mixed generations, nor a dead daemon count sessions; the candidate can. */
export function asksCandidateForLiveDaemons(
  census: MurcottdTerminalCensus,
  force: MurcottdUpdateForce | undefined
): boolean {
  // Only full force probes an uncounted census: a failed probe must not mark a deferred host incompatible.
  return (
    censusNeedsHostDaemonProtocols(census) ||
    // A stopped incumbent leaves only daemons to rule out, and only the candidate can (#52171).
    census.incumbentStopped === true ||
    (force === true && census.liveSessions === null && isAnsweredMurcottdTerminalCensus(census))
  )
}

/** Whether a deferral may still clear once the candidate names the live daemons. */
export function awaitsCandidateDaemonProbe(
  census: MurcottdTerminalCensus,
  plan: MurcottdUpdatePlan,
  asksCandidate: boolean
): boolean {
  return (
    asksCandidate &&
    plan.action === 'defer' &&
    (plan.code === 'murcottd_update_daemon_protocol_unverifiable' ||
      census.incumbentStopped === true)
  )
}

export function murcottdUpdatePlanner(
  record: MurcottdActivationRecord,
  candidateVersion: string,
  force: MurcottdUpdateForce | undefined
): (census: MurcottdTerminalCensus, hostDaemonProtocols?: readonly number[]) => MurcottdUpdatePlan {
  return (census, hostDaemonProtocols) =>
    planMurcottdUpdate({
      record,
      candidateVersion,
      census,
      candidateDaemonProtocol: CURRENT_MURCOTTD_DAEMON_PROTOCOL,
      ...(hostDaemonProtocols ? { hostDaemonProtocols } : {}),
      ...(force !== undefined ? { force } : {})
    })
}
