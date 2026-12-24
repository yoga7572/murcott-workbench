// Who an Murcott child is: its terminal, pane, chat session, launch, hook channel, bot, agent team, host
// stamp and remote target. Each child gets these from the Murcott that starts it. A host process (the
// desktop app, Electron serve, murcottd, the terminal daemon) is never such a child itself, so any copy it
// inherited names a terminal or agent of whichever Murcott launched it, and a child holding it could pass
// as that owner terminal.
import {
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  MURCOTT_ACP_DIRECT_MCP_AGENT_ENV,
  MURCOTT_AGENT_SESSION_SPAWN_TOKEN_ENV,
  MURCOTT_AGENT_SESSION_TOOL_TOKEN_ENV,
  MURCOTT_SHARED_TOOL_PROCESS_PROVIDER_ENV,
  REMOTE_RUNTIME_SELECTOR_ENV_KEYS
} from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV
} from '../../../../shared/orchestration/orchestration-compatibility-evidence'
import { AGENT_PANE_HOOK_ENV_KEYS, MURCOTT_AGENT_SESSION_CALLER_ENV_KEYS } from './spawn-env-keys'

export { REMOTE_RUNTIME_SELECTOR_ENV_KEYS }

/** Set on an agent-teams leader pane (claude-agent-teams-service.ts). */
export const AGENT_TEAMS_TEAM_ID_ENV = 'MURCOTT_AGENT_TEAMS_TEAM_ID'

export const INHERITED_MURCOTT_IDENTITY_ENV_KEYS: readonly string[] = [
  'MURCOTT_TERMINAL_HANDLE',
  ...AGENT_PANE_HOOK_ENV_KEYS,
  ...MURCOTT_AGENT_SESSION_CALLER_ENV_KEYS,
  MURCOTT_AGENT_SESSION_SPAWN_TOKEN_ENV,
  MURCOTT_AGENT_SESSION_TOOL_TOKEN_ENV,
  MURCOTT_SHARED_TOOL_PROCESS_PROVIDER_ENV,
  MURCOTT_ACP_DIRECT_MCP_AGENT_ENV,
  // Shared Antigravity server exports these to child shells; strip so nested providers cannot inherit them.
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_APP_DATA_DIR',
  // A pane's workspace scope (terminal-workspace-scope.ts).
  'MURCOTT_WORKSPACE_ID',
  'MURCOTT_PROJECT_GROUP_ID',
  'MURCOTT_WORKSPACE_ROOT',
  BOT_TOOLS_TOKEN_ENV,
  MCP_TOKEN_ENV,
  ...REMOTE_RUNTIME_SELECTOR_ENV_KEYS,
  AGENT_TEAMS_TEAM_ID_ENV,
  'MURCOTT_AGENT_TEAMS_TOKEN',
  'MURCOTT_AGENT_TEAMS_LEADER_PANE',
  'MURCOTT_AGENT_TEAMS_SHIM_DIR',
  // A WSL pane's host stamp (wsl-murcott-env.ts).
  ORCHESTRATION_COMPATIBILITY_HOST_KIND_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_ID_ENV,
  ORCHESTRATION_COMPATIBILITY_HOST_INCARNATION_ENV,
  ORCHESTRATION_COMPATIBILITY_ATTACHMENT_ENV
]

/** Also a user's own override (claude-agent-teams-shim-env.ts), so dropped only beside a team's id. */
export const INHERITED_MURCOTT_TEAM_ENV_KEYS: readonly string[] = ['MURCOTT_AGENT_TEAMS_SHIM_BIN']

function inheritedIdentityKeys(
  env: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform
): readonly string[] {
  if (platform !== 'win32') {
    return env[AGENT_TEAMS_TEAM_ID_ENV]
      ? [...INHERITED_MURCOTT_IDENTITY_ENV_KEYS, ...INHERITED_MURCOTT_TEAM_ENV_KEYS]
      : INHERITED_MURCOTT_IDENTITY_ENV_KEYS
  }

  // A spread of Windows process.env loses case-insensitive lookup.
  const keys = Object.keys(env)
  const inTeam = keys.some((key) => key.toUpperCase() === AGENT_TEAMS_TEAM_ID_ENV && env[key])
  return keys.filter((key) => {
    const name = key.toUpperCase()
    return (
      INHERITED_MURCOTT_IDENTITY_ENV_KEYS.includes(name) ||
      (inTeam && INHERITED_MURCOTT_TEAM_ENV_KEYS.includes(name))
    )
  })
}

export function stripInheritedMurcottIdentityEnv(
  env: Readonly<Record<string, string>>,
  platform?: NodeJS.Platform
): Record<string, string>
export function stripInheritedMurcottIdentityEnv(
  env: Readonly<NodeJS.ProcessEnv>,
  platform?: NodeJS.Platform
): NodeJS.ProcessEnv
export function stripInheritedMurcottIdentityEnv(
  env: Readonly<NodeJS.ProcessEnv>,
  platform: NodeJS.Platform = process.platform
): NodeJS.ProcessEnv {
  const childEnv = { ...env }
  for (const key of inheritedIdentityKeys(childEnv, platform)) {
    delete childEnv[key]
  }
  return childEnv
}
