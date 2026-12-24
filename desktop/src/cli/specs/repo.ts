import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const REPO_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['repo', 'list'],
    summary: 'List repos registered in Murcott',
    usage: 'murcott-shell repo list [--json]',
    allowedFlags: [...GLOBAL_FLAGS]
  },
  {
    path: ['repo', 'add'],
    summary: 'Add a project to Murcott by filesystem path',
    usage: 'murcott-shell repo add --path <path> [--kind git|folder] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'path', 'kind'],
    notes: [
      'Defaults to git. Use --kind folder for an ordinary directory, including a parent of separate Git repositories; worktrees attached to a folder workspace appear in its Source Control panel, one section each.',
      'With --environment, --path must be an absolute path on that Murcott server.'
    ],
    examples: ['murcott-shell repo add --path /abs/path/to/folder --kind folder --json']
  },
  {
    path: ['repo', 'show'],
    summary: 'Show one registered repo',
    usage: 'murcott-shell repo show --repo <selector> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo']
  },
  {
    path: ['repo', 'set'],
    summary: "Set a repo's non-Murcott worktree visibility or browser profile",
    usage:
      'murcott-shell repo set --repo <selector> [--external-worktree-visibility show|hide|inherit] [--browser-profile <id>|inherit] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'external-worktree-visibility', 'browser-profile'],
    notes: [
      'show and hide override the global non-Murcott worktree visibility default for this repo; inherit clears the override.',
      'Per-worktree visibility rules still apply.',
      "--browser-profile picks the profile new browser tabs in this repo use, overriding the Browser setting's profile for new tabs; inherit clears it. Ids come from `murcott-shell tab profile list`; `default` is the Default profile."
    ],
    examples: [
      'murcott-shell repo set --repo path:/path/to/repo --external-worktree-visibility show --json',
      'murcott-shell repo set --repo name:acme-web --browser-profile <profileId> --json'
    ]
  },
  {
    path: ['repo', 'hide'],
    summary: "Hide a project from Murcott's sidebar",
    usage: 'murcott-shell repo hide --repo <selector> [--host <host>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'host'],
    notes: [
      'Only the view changes: open terminals, agents, automations and scripts keep running, and repo list still lists the repo with hiddenAt set.',
      "Hiding applies to one host's copy; with --host, it picks which copy of a repo set up on several hosts.",
      'On a paired Murcott server the flag lives on that server, so it hides the project for everyone connected to it.'
    ],
    examples: ['murcott-shell repo hide --repo name:murcott-shell --json']
  },
  {
    path: ['repo', 'unhide'],
    summary: "Show a hidden project in Murcott's sidebar again",
    usage: 'murcott-shell repo unhide --repo <selector> [--host <host>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'host'],
    notes: [
      "Shows one host's copy again; on a paired Murcott server, for everyone connected to it."
    ]
  },
  {
    path: ['repo', 'set-base-ref'],
    summary: "Set the repo's default base ref for future worktrees",
    usage: 'murcott-shell repo set-base-ref --repo <selector> --ref <ref> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'ref']
  },
  {
    path: ['repo', 'search-refs'],
    summary: 'Search branch/tag refs within a repo',
    usage: 'murcott-shell repo search-refs --repo <selector> --query <text> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'repo', 'query', 'limit']
  }
]
