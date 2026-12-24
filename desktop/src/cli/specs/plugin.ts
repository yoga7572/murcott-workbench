import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'
import { LOCAL_COMMAND_FLAGS } from '../arguments/args'
import { PLUGIN_TEMPLATE_NAMES } from '../plugins/authoring/plugin-template-names'
import { PLUGIN_DEV_HOOK_COMMAND_SPEC, PLUGIN_DEV_REQUEST_COMMAND_SPEC } from './plugin-dev-request'

const TEMPLATES = PLUGIN_TEMPLATE_NAMES.join('|')

const EXIT_CODES_NOTE =
  'Exit codes: 0 ok, 1 error, 2 the plugin is invalid (plugin_invalid), 3 approval is needed (approval_required or approval_stale).'

export const PLUGIN_AUTHORING_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['plugin', 'create'],
    summary: 'Scaffold a new Murcott plugin from a template',
    usage: `murcott-shell plugin create <dir> --template <${TEMPLATES}> [--publisher <name>] [--id <id>] [--name <display name>] [--json]`,
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dir', 'template', 'publisher', 'id', 'name'],
    positionalArgs: ['dir'],
    notes: [
      'Writes into a new or empty folder (a .git folder is allowed) and never overwrites; it runs no Git, package install or plugin code.',
      'theme, terminal-theme, icon-theme, syntax and language-pack are content only: loading them never needs approval.',
      'editor and panel run code in a sandboxed frame: loading them prints the access they ask for and needs --approve.',
      'components is a panel written in TSX with Murcott components and no build step; it also writes the editor typings to .murcott-shell/types (see `murcott-shell plugin types`).',
      'worker-panel is a components panel plus its own TypeScript worker (`main`): requests, posts and storage typed by one src/protocol.ts, with panel and worker tests for `murcott-shell plugin test`. It needs --approve to load.',
      'hook is a worker-only guard on `terminal.send` that refuses dangerous commands and fails closed (`onError: "deny"`), with a test for `murcott-shell plugin test`. It needs --approve to load.',
      'The id defaults to the folder name. Leave out --publisher: Murcott names the publisher after the repository owner (or `local` for a folder). Pass it only to support Murcott older than 1.4.246, and then it must be that owner.',
      'Runs on the machine that runs this command; it does not reach the Murcott app.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'murcott-shell plugin create ./dusk-theme --template theme --publisher acme',
      'murcott-shell plugin create ./notes-editor --template editor --name "Notes" --json',
      'murcott-shell plugin create ./todo-panel --template components',
      'murcott-shell plugin create ./counter --template worker-panel',
      'murcott-shell plugin create ./guard --template hook'
    ]
  },
  {
    path: ['plugin', 'types'],
    summary: 'Write the TypeScript typings for Murcott plugins into a plugin folder',
    usage: 'murcott-shell plugin types <dir> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dir'],
    positionalArgs: ['dir'],
    notes: [
      'Writes .murcott-shell/types/murcott/index.d.ts and .murcott-shell/types/tsconfig.json; extend it from the plugin tsconfig (`"extends": "./.murcott-shell/types/tsconfig.json"`). `.murcott-shell/` ignores itself in Git, and Murcott skips it when loading a development folder.',
      'The typings match the Murcott this CLI belongs to. `murcott-shell plugin dev load` rewrites them for folders that use TypeScript or components panels.',
      'Runs on the machine that runs this command; it does not reach the Murcott app.',
      EXIT_CODES_NOTE
    ],
    examples: ['murcott-shell plugin types .']
  },
  {
    path: ['plugin', 'test'],
    summary: "Run a plugin's own tests on this machine, unsandboxed: only for code you trust",
    usage: 'murcott-shell plugin test [dir] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dir'],
    positionalArgs: ['dir'],
    notes: [
      "Not sandboxed: this runs the plugin's code and tests on this machine with your user's full access, outside Murcott's plugin sandbox. Run it only on code you trust.",
      'Runs every *.spec.ts(x) (also .mts, .js, .jsx, .mjs) under the folder, skipping node_modules, .murcott-shell, dist and dot-folders. The folder defaults to the current one.',
      "Uses Node's built-in test runner (node:test), or the plugin's own vitest when it has one in node_modules. No config: `murcott` and `murcott/testing` resolve to the files this Murcott ships, and sources are transpiled and imported exactly as Murcott loads them.",
      'Runs on the `node` on PATH when it is 20.6 or newer, else on the Node built into Murcott, so no Node install is needed. It does not reach the Murcott app.',
      "Exit code: the runner's (0 when every test passes). With --json the runner output goes to stderr and one result object to stdout."
    ],
    examples: ['murcott-shell plugin test .', 'murcott-shell plugin test ./todo-panel --json']
  },
  {
    path: ['plugin', 'check'],
    summary:
      'Validate a plugin, render each components panel once on this machine (unsandboxed: only for code you trust), and statically check each custom editor',
    usage: 'murcott-shell plugin check [dir] [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'dir'],
    positionalArgs: ['dir'],
    notes: [
      "Not sandboxed: this runs the plugin's code on this machine with your user's full access, outside Murcott's plugin sandbox. Check only code you trust.",
      'Validates like `murcott-shell plugin validate`, then mounts each `ui: "components"` panel in Node against a stand-in host with the capabilities the manifest declares, and reports runtime errors (with file:line), layouts Murcott would refuse, and props it would drop.',
      'Runs on the `node` on PATH when it is 20.6 or newer, else on the Node built into Murcott. It does not reach the Murcott app.',
      'Exit codes: 0 ok, 1 a panel failed to render or an editor failed its static check (plugin_check_failed), 2 the plugin is invalid (plugin_invalid).'
    ],
    examples: ['murcott-shell plugin check .', 'murcott-shell plugin check ./todo-panel --json']
  },
  {
    path: ['plugin', 'validate'],
    summary: 'Check a plugin folder, manifest or catalog the way Murcott will load it',
    usage: 'murcott-shell plugin validate <dir|murcott-plugin.json|murcott-catalog.json> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'path'],
    positionalArgs: ['path'],
    notes: [
      'Runs the strict checks of `pnpm validate:plugin`: manifest, limits, execution profile, every theme, icon, syntax and translation file, and every file the manifest names.',
      'Offline; never runs plugin code. The result says whether loading needs --approve and what it would grant.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'murcott-shell plugin validate .',
      'murcott-shell plugin validate ./dusk-theme --json'
    ]
  },
  {
    path: ['plugin', 'inspect'],
    summary: 'Show what a plugin folder contributes, the access it asks for, and its content hash',
    usage: 'murcott-shell plugin inspect <dir> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'path'],
    positionalArgs: ['path'],
    notes: [
      'Validates like `murcott-shell plugin validate`, then hashes the files the way install does.',
      'Use it to show your user exactly what a plugin would be allowed to do before loading it.',
      EXIT_CODES_NOTE
    ],
    examples: ['murcott-shell plugin inspect ./notes-editor --json']
  },
  {
    path: ['plugin', 'release-entry'],
    summary: "Print the catalog release entry for a plugin folder's committed HEAD",
    usage: 'murcott-shell plugin release-entry <dir> [--json]',
    allowedFlags: [...LOCAL_COMMAND_FLAGS, 'path'],
    positionalArgs: ['path'],
    notes: [
      'Validates like `murcott-shell plugin validate`, then hashes the files of HEAD (not the working tree) the way install does, and prints the `releases` entry to paste into murcott-catalog.json, plus the `source.path` when the plugin is a subdirectory of its repository.',
      'Offline; runs only local read-only Git and never runs plugin code. Uncommitted changes are left out, with a note.',
      'Fails with plugin_invalid when the folder is invalid, and with invalid_argument when it is not committed in a Git repository or HEAD has no installable release.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'murcott-shell plugin release-entry .',
      'murcott-shell plugin release-entry ./gleam-syntax --json'
    ]
  }
]

const APPROVE_NOTE =
  'Content-only plugins (themes, icons, syntaxes, translations) need no approval. Anything that runs code or acts in Murcott fails with approval_required, which lists exactly what it would be granted, why, and the command to re-run with --approve <fingerprint>. The fingerprint is bound to that plugin, version, files and access; anything different needs a new one.'

export const PLUGIN_RUNTIME_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['plugin', 'list'],
    summary: 'List plugins on the Murcott host with their status and access level',
    usage: 'murcott-shell plugin list [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Status is running, idle, pending (waiting for approval), disabled, errored or invalid; dev marks development folders.'
    ],
    examples: ['murcott-shell plugin list --json']
  },
  {
    path: ['plugin', 'logs'],
    summary: 'Print the recent log lines of a plugin',
    usage: 'murcott-shell plugin logs <plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin'],
    positionalArgs: ['plugin'],
    notes: ['Shows the last lines a plugin worker printed and its activation errors.'],
    examples: ['murcott-shell plugin logs acme.notes --json']
  },
  {
    path: ['plugin', 'enable'],
    summary: 'Enable a plugin; code and capabilities need --approve',
    usage: 'murcott-shell plugin enable <plugin-key> [--approve <fingerprint>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin', 'approve'],
    positionalArgs: ['plugin'],
    notes: [
      APPROVE_NOTE,
      'Enabling a plugin that is already approved and running needs nothing; re-enabling a disabled plugin that runs code needs --approve again.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'murcott-shell plugin enable acme.dusk',
      'murcott-shell plugin enable acme.notes --approve ap1-…'
    ]
  },
  {
    path: ['plugin', 'disable'],
    summary: 'Disable a plugin',
    usage: 'murcott-shell plugin disable <plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin'],
    positionalArgs: ['plugin'],
    notes: [
      'Never needs approval. Pauses the automations the plugin created; enabling it again does not resume them.'
    ],
    examples: ['murcott-shell plugin disable acme.notes']
  },
  {
    path: ['plugin', 'system', 'on'],
    summary: 'Turn plugins on for the Murcott host',
    usage: 'murcott-shell plugin system on [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'The same switch as "Turn on plugins" in Settings → Plugins, for a host with no window such as `murcott-shell serve`.',
      'Approves nothing: only plugins approved earlier start; anything else still needs its own --approve.'
    ],
    examples: [
      'murcott-shell plugin system on',
      'murcott-shell plugin system on --environment build-box --json'
    ]
  },
  {
    path: ['plugin', 'system', 'off'],
    summary: 'Turn plugins off for the Murcott host',
    usage: 'murcott-shell plugin system off [--json]',
    allowedFlags: [...GLOBAL_FLAGS],
    notes: [
      'Stops every plugin and keeps installs, approvals and development folders. Never needs approval.',
      'Pauses the automations plugins created; they stay paused when plugins are turned back on.'
    ],
    examples: ['murcott-shell plugin system off']
  },
  {
    path: ['plugin', 'restart'],
    summary: "Stop a plugin's worker so its next command or event starts it fresh",
    usage: 'murcott-shell plugin restart <plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin'],
    positionalArgs: ['plugin'],
    notes: [
      'Never needs approval and keeps the plugin enabled. Also clears a worker stopped for crashing repeatedly.',
      'Dev folders restart their worker on file changes already; use this to rerun startup code.',
      EXIT_CODES_NOTE
    ],
    examples: ['murcott-shell plugin restart acme.notes']
  },
  {
    path: ['plugin', 'dev', 'watch'],
    summary: 'Load a plugin folder, then stream its logs and reloads until Ctrl-C',
    usage:
      'murcott-shell plugin dev watch <dir> [--check] [--shot <out-dir> [--shot-panel <id>]] [--approve <fingerprint>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dir', 'approve', 'check', 'shot', 'shot-panel'],
    positionalArgs: ['dir'],
    notes: [
      'The inner loop: loads the folder like `murcott-shell plugin dev load` (refreshing its .murcott-shell/types), then prints each log line its panels, editors and worker write, every reload a save causes, and status changes such as errored or invalid with the error.',
      'A first load that needs approval, run in a terminal without --json, shows the grants and asks `Approve and load? [y/N]`; yes loads it with that fingerprint and keeps watching. Anything else, --json or no terminal (agents, pipes) fails like `murcott-shell plugin dev load` (exit 3, with the re-run command).',
      'When an edit asks for new access it prints the `murcott-shell plugin dev reload <dir> --approve <fingerprint>` command to run from another shell; this one keeps watching.',
      'Ctrl-C unloads the folder (unless it was loaded before this command) and exits 0; a second Ctrl-C exits at once. If the connection to Murcott drops it says so and exits 1.',
      "--check runs `murcott-shell plugin check` after the load and after each reload and prints the result inline (one `check` event with --json; it fails while Murcott does not run the plugin, such as pending approval, even if the panels render). Like `murcott-shell plugin check` it runs the plugin's code on this machine, unsandboxed, so use it on code you trust; it needs a local folder.",
      '--shot <out-dir> opens one panel in the right sidebar once (the first, or --shot-panel <id>; an unknown id fails at start), then after the load and each reload that leaves the plugin running saves a PNG of it, like `murcott-shell plugin shot`, to <out-dir>/<plugin-key>-<panel>.png (overwritten; a `shot` event). It never switches the sidebar again: while you show another tab or close the sidebar it skips, with one `shot_skipped` event per time away, and resumes when the panel is back. With --check, the check runs first. Needs the Murcott desktop app.',
      '--json prints one JSON object per line: `loaded`, `log`, `reloaded`, `status`, `approval`, `check`, `shot`, `shot_skipped`, `warning`, `disconnected`, `unloaded` (field `type`). A failed first load prints the usual error envelope instead, on one line.',
      APPROVE_NOTE,
      'With --environment the folder is a path on that Murcott server; pass it absolute.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'murcott-shell plugin dev watch .',
      'murcott-shell plugin dev watch ./todo-panel --check',
      'murcott-shell plugin dev watch ./todo-panel --check --shot ./.murcott-shell/shots',
      'murcott-shell plugin dev watch ./notes-editor --json'
    ]
  },
  {
    path: ['plugin', 'dev', 'load'],
    summary: 'Load a plugin folder into Murcott as a development plugin',
    usage: 'murcott-shell plugin dev load <dir> [--approve <fingerprint>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dir', 'approve'],
    positionalArgs: ['dir'],
    notes: [
      'Adds the folder to Settings → Plugins → Development folders on the Murcott host; it overrides an installed plugin with the same key.',
      'Murcott reloads the plugin when its files change. For an approved panel, editor or worker, later code edits run without asking again; new access does not.',
      '.ts, .tsx, .mts and .jsx files load without a build step. When the folder uses them (or components panels) and is on this machine, this also refreshes its .murcott-shell/types typings, like `murcott-shell plugin types`.',
      APPROVE_NOTE,
      'Without approval the folder stays loaded but nothing in it runs.',
      'With --environment the folder is a path on that Murcott server; pass it absolute.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'murcott-shell plugin dev load ./dusk-theme',
      'murcott-shell plugin dev load ./notes-editor --json'
    ]
  },
  {
    path: ['plugin', 'dev', 'reload'],
    summary: 'Reload development plugins now, or one folder and re-check its approval',
    usage: 'murcott-shell plugin dev reload [<dir>] [--approve <fingerprint>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'dir', 'approve'],
    positionalArgs: ['dir'],
    notes: [
      'Murcott already reloads on file changes; use this when a change was missed (network or WSL folders) or after changing commands or shortcuts, which need a new approval.',
      EXIT_CODES_NOTE
    ],
    examples: [
      'murcott-shell plugin dev reload',
      'murcott-shell plugin dev reload ./notes-editor --json'
    ]
  },
  {
    path: ['plugin', 'dev', 'inspect'],
    summary: "Open DevTools for a plugin's open panels and editors",
    usage: 'murcott-shell plugin dev inspect <plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'plugin'],
    positionalArgs: ['plugin'],
    notes: [
      'Desktop app only: opens one detached DevTools window per open frame. Console errors and uncaught exceptions also reach `murcott-shell plugin logs` without it.',
      EXIT_CODES_NOTE
    ],
    examples: ['murcott-shell plugin dev inspect acme.notes']
  },
  {
    path: ['plugin', 'dev', 'emit'],
    summary: "Fire a test event at a development plugin's worker and open panels",
    usage: 'murcott-shell plugin dev emit <dir|plugin-key> <event> [--data <json>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target', 'event', 'data'],
    positionalArgs: ['target', 'event'],
    notes: [
      "Runs the worker's `murcott.events.on` handlers and the plugin's open panels' `murcott.on` handlers without the real trigger, under the normal rules: the plugin must be an approved development plugin granted the event's capability. The worker hears it when it lists the event in contributes.events (it starts if it is not running); an open panel hears it once it has subscribed. It is refused when nothing listens.",
      "--data is the payload as JSON, checked against the event's schema (the host API reference lists them). An unknown event is refused with the list of events.",
      'Prints `{ pluginKey, event, delivered: { worker, panels } }`: whether the worker got it and how many open panels did. Handler errors go to `murcott-shell plugin logs` and `murcott-shell plugin dev watch`.',
      'Installed plugins are refused; load the folder with `murcott-shell plugin dev load` first.'
    ],
    examples: [
      'murcott-shell plugin dev emit . workspace.created --data \'{"workspaceId":"wt-1","kind":"worktree","path":"/repo","branch":"main"}\'',
      'murcott-shell plugin dev emit acme.notes agent.status.changed --data \'{"workspaceId":null,"paneKey":"p1","state":"done","receivedAt":1}\' --json'
    ]
  },
  PLUGIN_DEV_HOOK_COMMAND_SPEC,
  PLUGIN_DEV_REQUEST_COMMAND_SPEC,
  {
    path: ['plugin', 'dev', 'unload'],
    summary: 'Remove a development folder from Murcott',
    usage: 'murcott-shell plugin dev unload <dir|plugin-key> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'target'],
    positionalArgs: ['target'],
    notes: [
      'Never needs approval. An installed plugin with the same key comes back, needing its own approval if access differs.'
    ],
    examples: [
      'murcott-shell plugin dev unload ./notes-editor',
      'murcott-shell plugin dev unload acme.notes'
    ]
  }
]
