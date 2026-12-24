import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

// Separate from `murcott-shell account` (agent accounts): this is the host's own Murcott account.
export const AUTH_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['auth', 'login'],
    summary: "Sign this host's Murcott in to your Murcott account",
    usage: 'murcott-shell auth login [--org <id|name>] [--switch] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'org', 'switch'],
    notes: [
      'Prints a link to open in any browser, and a code. Sign in there, check the page shows the same code, and approve; nothing is pasted back.',
      'The running Murcott on this host keeps the sign-in; this command never writes it. Start Murcott on this host first.',
      '--switch replaces an account that is already signed in. --org picks the organization when you belong to more than one.'
    ],
    examples: [
      'murcott-shell auth login',
      'murcott-shell auth login --org Acme',
      'murcott-shell auth login --switch'
    ]
  },
  {
    path: ['auth', 'status'],
    summary: "Show which Murcott account this host's Murcott is signed in to",
    usage: 'murcott-shell auth status [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: ['Exits 0 when signed in and 1 otherwise.'],
    examples: ['murcott-shell auth status']
  },
  {
    path: ['auth', 'logout'],
    summary: "Sign this host's Murcott out of its Murcott account",
    usage: 'murcott-shell auth logout [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    examples: ['murcott-shell auth logout']
  }
]
