import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'

export const AGENT_HOOK_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'hooks', 'prepare-codex'],
    summary: "Prepare a WSL pane's Murcott-managed Codex home before a shell launch",
    usage: 'murcott-shell agent hooks prepare-codex',
    allowedFlags: [...LOCAL_COMMAND_FLAGS]
  },
  {
    path: ['agent', 'hooks', 'status'],
    summary: 'Show whether Murcott-managed agent status hooks are enabled locally and on SSH hosts',
    usage: 'murcott-shell agent hooks status [--environment <name>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: [
      'murcott-shell agent hooks status',
      'murcott-shell agent hooks status --environment my-ssh-host',
      'murcott-shell agent hooks status --json'
    ]
  },
  {
    path: ['agent', 'hooks', 'off'],
    summary: 'Disable Murcott-managed agent status hooks and remove local hook entries',
    usage: 'murcott-shell agent hooks off [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['murcott-shell agent hooks off']
  },
  {
    path: ['agent', 'hooks', 'on'],
    summary: 'Enable Murcott-managed agent status hooks',
    usage: 'murcott-shell agent hooks on [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS],
    examples: ['murcott-shell agent hooks on']
  }
]
