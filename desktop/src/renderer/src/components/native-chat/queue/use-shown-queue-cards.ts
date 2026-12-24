import { useMemo } from 'react'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

/** Where the host types each card into an agent at rest, in their order, no card sends on its own. */
export function useShownQueueCards(
  cards: QueuedMessageCard[],
  typesAtRest: boolean
): QueuedMessageCard[] {
  return useMemo(
    () => (typesAtRest ? cards.map((card) => ({ ...card, waitsForAgent: true })) : cards),
    [cards, typesAtRest]
  )
}
