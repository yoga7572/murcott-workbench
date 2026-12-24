/** Murcott's Claude status hooks as a plugin folder, for a Claude whose config folder Murcott never hooked. */
export const CLAUDE_HOOK_PLUGIN_DIR_ENV = 'MURCOTT_CLAUDE_HOOK_PLUGIN_DIR'

export const CLAUDE_HOOK_PLUGIN_NAME = 'murcott-status-hooks'

// Base64 of the fixed `$ProgressPreference='SilentlyContinue'; ` lead every Murcott -EncodedCommand hook starts with.
const MURCOTT_ENCODED_HOOK_LEAD =
  'JABQAHIAbwBnAHIAZQBzAHMAUAByAGUAZgBlAHIAZQBuAGMAZQA9ACcAUwBpAGwAZQBuAHQAbAB5AEMAbwBuAHQAaQBuAHUAZQAnADsA'

/** Matches any Murcott-managed hook command in a settings file: script paths with either separator (JSON-escaped), the native .exe, encoded PowerShell. */
export const CLAUDE_MANAGED_HOOK_COMMAND_PATTERN = String.raw`\.murcott-shell.{1,2}agent-hooks|murcott-agent-hook\.exe|-EncodedCommand ${MURCOTT_ENCODED_HOOK_LEAD}`
