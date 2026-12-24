// What a line comes to once it is typed into the CLI's own terminal. The page asks before it sends, and the
// host before it takes, changes or settles a line, so both must read this one copy.

/** The command the CLI would take this line for, by its name (`/` alone has an empty one); null for a
 *  message, such as one that begins with a path. */
export function typedCommandName(text: string): string | null {
  return /^\s*\/([^\s/]*)(?:\s|$)/.exec(text)?.[1] ?? null
}

/** Exactly `/clear`, the way the CLI itself knows it. */
export function isTypedClearCommand(text: string): boolean {
  return text.trim() === '/clear'
}

/** The command a line is that only the terminal tab may send; null for a message, and for `/clear`. */
export function structuredAgentSessionTerminalCommand(text: string): string | null {
  return isTypedClearCommand(text) ? null : typedCommandName(text)
}
