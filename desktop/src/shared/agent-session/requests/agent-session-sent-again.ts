// A message in doubt, or one that was not sent, goes out again only when the person presses for it. The
// copy's id is made of the message's own and a number, so two presses ask the host for one copy.

export type AgentSessionSentAgain = {
  /** The number of the last copy. */
  copy: number
  /** It waits, went out or was typed; false once the person took it back from the queue. */
  out: boolean
}

const COPY = /^(.+):again:(\d+)$/

/** The id under which this message goes out again; null while a copy of it is out. */
export function sentAgainMessageId(
  clientMessageId: string,
  last: AgentSessionSentAgain | undefined
): string | null {
  return last?.out ? null : `${clientMessageId}:again:${last ? last.copy + 1 : 0}`
}

/** Which message an id is a copy of, and the how-manieth; null for a message of its own. */
export function readSentAgainMessageId(
  id: string
): { clientMessageId: string; copy: number } | null {
  const match = COPY.exec(id)
  return match ? { clientMessageId: match[1]!, copy: Number(match[2]) } : null
}
