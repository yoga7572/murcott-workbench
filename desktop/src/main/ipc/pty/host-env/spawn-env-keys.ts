import { MURCOTT_AGENT_SESSION_ID_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { MURCOTT_STRUCTURED_SESSION_ENV } from '../../../../shared/agent-launch/environment/structured-session-marker'
import {
  MURCOTT_SCRUB_SAFE_LAUNCH_ENV,
  MURCOTT_SCRUB_SAFE_PANE_ENV
} from '../../../../shared/agent-hook-listener/transport/agent-hook-scrub-safe-env'

export const AGENT_HOOK_RUNTIME_ENV_KEYS = [
  'MURCOTT_AGENT_HOOK_PORT',
  'MURCOTT_AGENT_HOOK_TOKEN',
  'MURCOTT_AGENT_HOOK_ENV',
  'MURCOTT_AGENT_HOOK_VERSION',
  'MURCOTT_AGENT_HOOK_TRANSPORT',
  'MURCOTT_AGENT_HOOK_ENDPOINT',
  CLAUDE_HOOK_PLUGIN_DIR_ENV,
  // Remove the reverted inherited path still present in older PTYs (#2778).
  'MURCOTT_CLAUDE_AGENT_STATUS_SETTINGS'
] as const

export const AGENT_PANE_HOOK_ENV_KEYS = [
  'MURCOTT_PANE_KEY',
  'MURCOTT_TAB_ID',
  'MURCOTT_WORKTREE_ID',
  'MURCOTT_AGENT_LAUNCH_TOKEN',
  MURCOTT_SCRUB_SAFE_PANE_ENV,
  MURCOTT_SCRUB_SAFE_LAUNCH_ENV,
  ...AGENT_HOOK_RUNTIME_ENV_KEYS
] as const

// Inherited structured-session IDs would make every pane claim the parent orchestration caller.
export const MURCOTT_AGENT_SESSION_CALLER_ENV_KEYS = [
  MURCOTT_AGENT_SESSION_ID_ENV,
  MURCOTT_STRUCTURED_SESSION_ENV
] as const
