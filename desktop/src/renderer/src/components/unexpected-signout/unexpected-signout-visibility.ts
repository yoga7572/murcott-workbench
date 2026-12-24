import type { MurcottProfileAuthStatus } from '../../../../shared/murcott-profiles/murcott-profiles'

export type UnexpectedSignoutGate = {
  authStatus: MurcottProfileAuthStatus | null
  persistedUIReady: boolean
  dismissedEventIds: readonly string[]
}

export function unexpectedSignoutEventIdOf(
  authStatus: MurcottProfileAuthStatus | null
): string | null {
  if (
    authStatus?.configured !== true ||
    authStatus.state !== 'reconnect-required' ||
    authStatus.cloud == null
  ) {
    return null
  }
  const eventId = authStatus.cloud.unexpectedSignoutEventId
  return typeof eventId === 'string' && eventId.length > 0 ? eventId : null
}

export function shouldShowUnexpectedSignoutCard(gate: UnexpectedSignoutGate): boolean {
  if (!gate.persistedUIReady) {
    return false
  }
  const eventId = unexpectedSignoutEventIdOf(gate.authStatus)
  if (eventId === null) {
    return false
  }
  return !gate.dismissedEventIds.includes(eventId)
}
