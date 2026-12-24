import type { MurcottRuntimeService } from '../../../murcott-runtime'

/** A server's prompt came, went or moved: the agents' Needs you, Home and sidebar rows re-read.
 *  No ids: every agent's. */
export function notifyPairedServerCardsChanged(
  runtime: Pick<MurcottRuntimeService, 'notifyBotsChanged'>,
  botIds?: readonly string[]
): void {
  runtime.notifyBotsChanged({ kinds: ['chats', 'bot'], ...(botIds ? { botIds } : {}) })
}
