// The host records quit/update/crash/reboot on the cut-turn row for Continue. Unknown wire causes retain the row's words without a named cause.

/** `reboot`: the computer restarted, which ends even agents the terminal host keeps. */
export const AGENT_SESSION_MURCOTT_STOP_CAUSES = ['update', 'quit', 'crash', 'reboot'] as const
/** The row's presentation, so a client that re-words host rows it can't name passes it through. */
export const AGENT_SESSION_MURCOTT_STOP_PRESENTATION = 'murcott-stop'
export type AgentSessionMurcottStopCause = (typeof AGENT_SESSION_MURCOTT_STOP_CAUSES)[number]
export type AgentSessionMurcottStop = { cause: AgentSessionMurcottStopCause }

export function isAgentSessionMurcottStopCause(
  value: unknown
): value is AgentSessionMurcottStopCause {
  return AGENT_SESSION_MURCOTT_STOP_CAUSES.some((cause) => cause === value)
}

/** Nobody chose this stop, so no offer was recorded before it: startup records the cut itself. */
export function isUnplannedAgentSessionMurcottStop(
  cause: AgentSessionMurcottStopCause | null | undefined
): boolean {
  return cause === 'crash' || cause === 'reboot'
}

/** The stop a row states, when this build knows its cause. */
export function readAgentSessionMurcottStop(value: unknown): AgentSessionMurcottStop | undefined {
  const cause =
    typeof value === 'object' && value !== null && 'cause' in value ? value.cause : undefined
  return isAgentSessionMurcottStopCause(cause) ? { cause } : undefined
}
