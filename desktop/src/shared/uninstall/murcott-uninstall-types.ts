/** How this copy of Murcott was installed; decides the last step the user takes to delete the app. */
export type MurcottUninstallInstallKind =
  | 'mac-app'
  | 'mac-homebrew'
  | 'windows-installer'
  | 'linux-appimage'
  | 'linux-package'
  | 'unknown'

/** One part of the cleanup, run in this order. */
export type MurcottUninstallStep =
  | 'agent-hooks'
  | 'cli-command'
  | 'background-service'
  | 'hook-scripts'
  | 'ssh-hosts'
  | 'terminal-daemon'

export const MURCOTT_UNINSTALL_STEPS: readonly MurcottUninstallStep[] = [
  'agent-hooks',
  'cli-command',
  'background-service',
  'hook-scripts',
  'ssh-hosts',
  // Last, so no other step depends on it; it ends the user's open terminals.
  'terminal-daemon'
]

/**
 * `kept-shared`: another Murcott build still uses it, so it stays.
 * `needs-user`: Murcott can't do it from here (an offline SSH host); the entry names what to run.
 */
export type MurcottUninstallEntryState =
  | 'present'
  | 'removed'
  | 'kept-shared'
  | 'needs-user'
  | 'error'

/** A file Murcott changes; `murcottData` is set when it sits in Murcott's own data folder. */
export type MurcottUninstallPath = {
  /** The full path, with the home folder shown as `~`. */
  path: string
  /** `relative` is the part after the account home or the data folder. */
  murcottData: { kind: 'codex-account' | 'app-data'; relative: string } | null
}

export type MurcottUninstallAgentEntry = {
  agent: string
  /** Every file Murcott changes or deletes for this agent. */
  paths: MurcottUninstallPath[]
  state: MurcottUninstallEntryState
  /** One short line, e.g. "Permission denied". */
  detail: string | null
}

export type MurcottUninstallHostEntry = {
  hostId: string
  label: string
  connected: boolean
  state: MurcottUninstallEntryState
  detail: string | null
}

export type MurcottUninstallSimpleEntry = {
  /** What the row shows on the right: a path, a command name, or a service label. */
  location: string
  state: MurcottUninstallEntryState
  detail: string | null
  /** Internal, not rendered: the directory the background service units were found in when planned. */
  unitDirectory?: string
}

/** What would change, and after a step runs, what did. Steps with nothing to do are null or empty. */
export type MurcottUninstallPlan = {
  /** Main retains the approved daemon identities for this preview. */
  readonly planId?: string
  installKind: MurcottUninstallInstallKind
  agents: MurcottUninstallAgentEntry[]
  cliCommand: (MurcottUninstallSimpleEntry & { commandName: string }) | null
  backgroundService: MurcottUninstallSimpleEntry | null
  hookScripts: MurcottUninstallSimpleEntry | null
  hosts: MurcottUninstallHostEntry[]
  /** This machine's terminal daemon, present only while one is running; stopping it ends open terminals. */
  terminalDaemon: MurcottUninstallSimpleEntry | null
  /** Set when another Murcott build (stable, RC or dev) still uses the shared hooks. */
  otherMurcottBuildName: string | null
  /** The app bundle, AppImage or install folder to reveal, when there is one. */
  appPath: string | null
  /** The command that deletes the app when the OS needs one (Homebrew, apt, dnf). */
  removeAppCommand: string | null
}

export type MurcottUninstallCommitPlanResult =
  | { status: 'committed'; plan: MurcottUninstallPlan }
  | { status: 'reconfirm'; plan: MurcottUninstallPlan }

export type MurcottUninstallRunStepArgs = {
  step: MurcottUninstallStep
  /** Retry only these agents or hosts. */
  only?: string[]
}

export type MurcottUninstallFinishAction = 'quit' | 'reveal-app' | 'open-windows-uninstaller'
