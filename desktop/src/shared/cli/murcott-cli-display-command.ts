import { isCommandToolName } from '../native-chat/tools/native-chat-tool-activity'
import { escapeRegex } from '../text/regex-escaping'

/** How bot prompts launch this session's Murcott CLI on POSIX shells; a login shell's PATH can name another install. */
export const MURCOTT_CLI_SHELL_LAUNCHER = '"${MURCOTT_CLI_COMMAND:-murcott-shell}"'

// A run position: input start or a command separator, then any reserved word, env assignment or
// `timeout N` before the command. Quoted strings and escaped characters are consumed whole (quotes to the
// end when unclosed), so a launcher inside a quoted argument or after `\;` is never at a run position.
const RUN_PREFIX = String.raw`(?:^|[;&|(\n])(?:[ \t]*(?:(?:if|then|elif|else|do|while|until|!|\{)(?=[ \t])|[A-Za-z_]\w*=(?:[^\s;&|()'"\\]|\\.|'[^']*'|"(?:\\[\s\S]|[^"\\])*")*(?=[ \t])|timeout[ \t]+[^\s;&|()'"]+(?=[ \t])))*[ \t]*`
const LAUNCHER_AT_RUN_POSITION = new RegExp(
  String.raw`(${RUN_PREFIX})${escapeRegex(MURCOTT_CLI_SHELL_LAUNCHER)}|'[^']*(?:'|$)|"(?:\\[\s\S]|[^"\\])*(?:"|$)|\\[\s\S]`,
  'g'
)

function plainLauncher(match: string, runPrefix: string | undefined): string {
  return runPrefix === undefined ? match : `${runPrefix}murcott`
}

/** A shell tool's command as the owner reads it: the launcher reads `murcott-shell` where it runs, and a search for it stays as written. Display only. */
export function murcottCliDisplayToolInput(
  toolName: string | null | undefined,
  input: string
): string {
  return input.includes(MURCOTT_CLI_SHELL_LAUNCHER) && isCommandToolName(toolName ?? '')
    ? input.replace(LAUNCHER_AT_RUN_POSITION, plainLauncher)
    : input
}
