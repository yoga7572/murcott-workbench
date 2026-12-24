// Slash commands of a chat whose host types into the CLI's own terminal: `/clear` goes as typed, and
// every other command belongs in the terminal.
import { structuredComposerFailure } from '../failures/structured-agent-session-composer-failure'
import type { StructuredAgentSessionCommandOutcome } from './structured-agent-session-composer'
import { structuredAgentSessionTerminalCommand } from './structured-agent-session-typed-line'

/** What sending `text` from such a chat comes to: a message goes on its way, a command is refused. */
export function structuredAgentSessionTerminalCommandOutcome(
  text: string
): StructuredAgentSessionCommandOutcome {
  const name = structuredAgentSessionTerminalCommand(text)
  return name === null
    ? { handled: false, accepted: false, error: null }
    : {
        handled: true,
        accepted: false,
        ...structuredComposerFailure('commandBelongsInTerminal', { name })
      }
}
