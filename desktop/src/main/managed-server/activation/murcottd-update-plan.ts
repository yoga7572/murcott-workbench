import type { MurcottdActivationRecord } from './murcottd-activation-record'
import {
  MURCOTTD_UPDATE_CHATS_RUNNING_CODE,
  MURCOTTD_UPDATE_CHATS_UNCOUNTED_CODE
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import {
  describeMurcottdLiveWork,
  isAnsweredMurcottdTerminalCensus,
  type MurcottdTerminalCensus
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import {
  assessMurcottdLiveDaemonCrossing,
  describeDaemonProtocols
} from './murcottd-daemon-protocol-crossing'

import type { MurcottdDaemonProtocolFacts } from './murcottd-daemon-protocol-crossing'
import { planPastStoppedIncumbent } from './murcottd-stopped-incumbent-plan'

export type MurcottdUpdateDecision =
  | { action: 'noop'; reason: string }
  | {
      action: 'proceed'
      preservesLiveDaemon: boolean
      notes: string[]
    }
  | {
      action: 'defer'
      code: MurcottdUpdateDeferCode
      reason: string
      /** Full force may pass this: an answered, uncounted census, once the candidate proves no daemon. */
      forceable?: true
      /** Counted live terminals the update would carry across; only on a terminals-running deferral. */
      liveTerminals?: number
    }

/** A recount that lost the first census's in-process count cannot show no in-process terminal is starting. */
export function recountLostInProcessCount(
  first: MurcottdTerminalCensus,
  recounted: MurcottdTerminalCensus
): MurcottdUpdateDecision | null {
  return typeof first.inProcessSessions === 'number' &&
    typeof recounted.inProcessSessions !== 'number'
    ? {
        action: 'defer',
        code: 'murcottd_update_terminal_census_unavailable',
        reason:
          'The server could not count the terminals it runs itself right before the stop, so ' +
          'nothing was stopped. Murcott will try the update again.'
      }
    : null
}

/** `live-terminals` passes only a counted live-terminal deferral, never an uncounted census. */
export type MurcottdUpdateForce = boolean | 'live-terminals'

export type MurcottdUpdateDeferCode =
  | 'murcottd_update_terminals_running'
  | 'murcottd_update_terminal_census_unavailable'
  | 'murcottd_update_strands_live_terminals'
  | 'murcottd_update_daemon_protocol_unverifiable'
  | 'murcottd_update_ends_in_process_terminals'
  | typeof MURCOTTD_UPDATE_CHATS_RUNNING_CODE
  | typeof MURCOTTD_UPDATE_CHATS_UNCOUNTED_CODE

/** Defer live-session mixed-build pairs unless the operator chooses force; force cannot authorize an unsupported daemon protocol. */
export function planMurcottdUpdate(input: {
  record: MurcottdActivationRecord
  candidateVersion: string
  census: MurcottdTerminalCensus
  candidateDaemonProtocol: MurcottdDaemonProtocolFacts
  /** Daemon generations the candidate found alive on the host; consulted when the census cannot name them, or under force when it is uncounted. */
  hostDaemonProtocols?: readonly number[]
  force?: MurcottdUpdateForce
}): MurcottdUpdateDecision {
  if (input.record.active === input.candidateVersion) {
    return {
      action: 'noop',
      reason: `${input.candidateVersion} is already the active version; nothing to restart.`
    }
  }
  // An uncounted or pre-field in-process count stays unknown here; only force may pass it, below.
  const inProcess = input.census.inProcessSessions ?? 0
  // In-process terminals cannot survive restart; force cannot override a counted one, with or without a daemon.
  if (inProcess > 0) {
    return {
      action: 'defer',
      code: 'murcottd_update_ends_in_process_terminals',
      reason:
        `${inProcess} terminal${inProcess === 1 ? ' runs' : 's run'} inside the murcottd process ` +
        'itself because its terminal daemon is degraded or not running. Any restart ends ' +
        `${inProcess === 1 ? 'it' : 'them'}, and forcing the update cannot keep ` +
        `${inProcess === 1 ? 'it' : 'them'} alive. Close ${inProcess === 1 ? 'it' : 'them'}, ` +
        'then update.'
    }
  }
  const crossing = assessMurcottdLiveDaemonCrossing(
    input.census,
    input.candidateDaemonProtocol,
    input.hostDaemonProtocols
  )
  // Force can accept mixed builds, never unreachable terminals.
  if (crossing.state === 'strands-live-terminals') {
    return {
      action: 'defer',
      code: 'murcottd_update_strands_live_terminals',
      reason:
        `A terminal daemon on this host speaks ${describeDaemonProtocols(crossing.unattachable)}, ` +
        `which murcottd ${input.candidateVersion} cannot attach to. Restarting now would leave ` +
        'any terminals or kept chats it runs unreachable. Update when both have finished.'
    }
  }
  const { liveSessions } = input.census
  // A dead incumbent is no reason to wait forever; the candidate's daemon probe decides (#52171).
  if (liveSessions === null && input.census.incumbentStopped) {
    return planPastStoppedIncumbent(input)
  }
  // The census answered and the candidate proved every daemon generation dead: no daemon terminal can be stranded.
  if (
    liveSessions === null &&
    input.census.liveRelays !== null &&
    input.force === true &&
    input.hostDaemonProtocols?.length === 0 &&
    isAnsweredMurcottdTerminalCensus(input.census)
  ) {
    return {
      action: 'proceed',
      preservesLiveDaemon: false,
      notes: [
        input.census.inProcessSessions === 0
          ? 'Forced while no terminal daemon is running and murcottd runs no terminals itself.'
          : 'Forced while no terminal daemon is running. This murcottd cannot count the terminals ' +
            'it runs itself, and they end with the restart.'
      ]
    }
  }
  // Only an uncounted census the server answered can pass on a later force; a counted one never can.
  const forceable =
    liveSessions === null &&
    input.census.liveRelays !== null &&
    isAnsweredMurcottdTerminalCensus(input.census)
  // A census that never reached a daemon names the check that blocked it, not a silent daemon (#51014).
  if (liveSessions === null && input.census.unansweredBecause && input.force !== true) {
    return {
      action: 'defer',
      code: 'murcottd_update_terminal_census_unavailable',
      reason:
        `${input.census.unansweredBecause} So this update cannot tell whether work is running ` +
        'on the host, and it waits. Retry once that clears.'
    }
  }
  if (input.force && crossing.state === 'unverifiable') {
    return {
      action: 'defer',
      code: 'murcottd_update_daemon_protocol_unverifiable',
      ...(forceable ? { forceable: true } : {}),
      // Under full force an unwoken incumbent still names its check, not a silent daemon (#51014).
      reason: input.census.unansweredBecause
        ? `${input.census.unansweredBecause} So this update cannot show that murcottd ` +
          `${input.candidateVersion} will reach any terminals it is forced past. Retry once ` +
          'that clears.'
        : 'The terminal daemon did not report its protocol, so this update cannot show that ' +
          `murcottd ${input.candidateVersion} will reach the terminals it is forced past. Retry ` +
          'when the daemon answers or has stopped.'
    }
  }
  if (liveSessions === null) {
    if (input.force !== true) {
      return {
        action: 'defer',
        code: 'murcottd_update_terminal_census_unavailable',
        ...(forceable ? { forceable: true } : {}),
        reason:
          'The terminal daemon did not answer a session count, so this update cannot tell ' +
          'whether work is running on the host. Retry, or force the update: it goes ahead only ' +
          'if no terminal daemon is running, and terminals murcottd runs itself end.'
      }
    }
    return {
      action: 'proceed',
      // Unknown census must preserve possible live sessions; never assume the daemon replaceable.
      preservesLiveDaemon: true,
      notes: [
        'Forced with an unverifiable session count. Planning as if terminals are live: the ' +
          'daemon will be preserved across the restart, and the outgoing version directory ' +
          'stays pinned against GC.'
      ]
    }
  }
  // A chat's provider runs inside murcottd, so the restart ends its turn though terminals survive;
  // passing live terminals never covers that. Only full force (which accepts losses) goes on.
  const chats = input.census.chatSessions
  if (liveSessions > 0 && typeof chats === 'number' && chats > 0 && input.force !== true) {
    return {
      action: 'defer',
      code: MURCOTTD_UPDATE_CHATS_RUNNING_CODE,
      reason:
        `${chats} chat${chats === 1 ? ' runs' : 's run'} on this host, and restarting its server ` +
        'would end their current turns. Update when they finish.'
    }
  }
  // Servers from before chat counts, or a count that failed, may still run chats. Said up front so
  // plain Update doesn't offer passing terminals that would only stop here.
  if (liveSessions > 0 && typeof chats !== 'number' && input.force !== true) {
    return {
      action: 'defer',
      code: MURCOTTD_UPDATE_CHATS_UNCOUNTED_CODE,
      reason:
        'This host’s server did not report whether chats run on it, and restarting it would ' +
        'end their current turns. Update when the host is idle.'
    }
  }
  if (liveSessions > 0 && !input.force) {
    return {
      action: 'defer',
      code: 'murcottd_update_terminals_running',
      liveTerminals: liveSessions,
      reason:
        `This host has ${describeMurcottdLiveWork(liveSessions, input.census.liveRelays)}. ` +
        'The restart would not kill them — the daemon is preserved — but the host would run ' +
        `murcottd ${input.candidateVersion} against a daemon forked from ` +
        `${input.record.active ?? 'the previous build'} until they all exit. Update when the ` +
        'host is idle, or force it.'
    }
  }
  if (liveSessions > 0) {
    return {
      action: 'proceed',
      preservesLiveDaemon: true,
      notes: [
        `Forced with ${describeMurcottdLiveWork(liveSessions, input.census.liveRelays)}. They survive ` +
          'the restart on the existing daemon; the outgoing version directory stays pinned ' +
          'against GC because that daemon was forked from it.'
      ]
    }
  }
  return {
    action: 'proceed',
    // At zero sessions daemon-init can safely replace the old daemon.
    preservesLiveDaemon: false,
    notes: [
      'No terminals are running, so the daemon is replaced by one forked from the new bundle.'
    ]
  }
}
