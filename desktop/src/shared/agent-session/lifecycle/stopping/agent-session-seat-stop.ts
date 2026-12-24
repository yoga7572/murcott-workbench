import * as z from 'zod'

/** On the row about a turn its CLI could not finish: what ended it, and what the CLI said of it. */
export const AgentSessionSeatStopSchema = z.object({
  /** Open: a newer host may name a kind this build does not know, which reads as `other`. */
  kind: z.string().min(1),
  /** The CLI's own words. Absent where it gave none. */
  reason: z.string().optional(),
  /** When the limit resets, only where the CLI gave the time itself. */
  resetsAt: z.number().optional(),
  /** The seat still waits to be told to take messages again. */
  held: z.literal(true).optional(),
  /** The CLI was started again in a new tab, and the old one stays: a program still runs in it. */
  oldTabKept: z.literal(true).optional()
})

export type AgentSessionSeatStop = z.infer<typeof AgentSessionSeatStopSchema>

export type AgentSessionSeatStopFields = {
  /** On the line about a turn its CLI could not finish; `itemId` is the row its button names. */
  seatStop?: AgentSessionSeatStop & { itemId?: string }
  /** On the line that says the CLI asks for something in its terminal: the tab its button leads to. */
  terminalTabId?: string
}
