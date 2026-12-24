import type { FolderWorkspace } from '../folder-workspaces/folder-workspace-types'
import type { Repo } from '../repository/repo-types'
import type { SavedPortForward, SshRemotePtyLease } from '../remote-runtime/ssh/ssh-types'

export const MURCOTTD_MIGRATION_DEPENDENCY_KINDS = [
  'saved-port-forward',
  'terminal-lease',
  'terminal-recovery',
  'workspace-session',
  'worktree-metadata',
  'worktree-lineage',
  'workspace-lineage',
  'sparse-preset',
  'retired-worktree-name',
  'automation',
  'automation-run',
  'mobile-tab-selection',
  'ui-routing'
] as const

export type MurcottdMigrationDependencyKind = (typeof MURCOTTD_MIGRATION_DEPENDENCY_KINDS)[number]

export type MurcottdMigrationDependency = {
  kind: MurcottdMigrationDependencyKind
  count: number
  /** A bounded sample of what holds the reference, so the user can find and clear it. */
  names?: string[]
}

export type MurcottdMigrationRepository = Pick<Repo, 'id' | 'path' | 'displayName' | 'kind'>
export type MurcottdMigrationFolderWorkspace = Pick<FolderWorkspace, 'id' | 'name' | 'folderPath'>
export type MurcottdMigrationTerminalLease = Pick<
  SshRemotePtyLease,
  'ptyId' | 'worktreeId' | 'tabId' | 'leafId' | 'state' | 'updatedAt'
>

export type MurcottdMigrationBlocker =
  | {
      code: 'murcottd_migration_target_not_found'
      category: 'registration'
    }
  | {
      code: 'murcottd_migration_target_owned'
      category: 'exclusive-ownership'
      holder:
        | { kind: 'runtime'; runtimeId: string }
        | { kind: 'managed-server'; environmentId: string }
    }
  | {
      /** Owned by the asking environment, but no durable record of why. */
      code: 'murcottd_migration_owner_unrecorded'
      category: 'exclusive-ownership'
    }
  | {
      code: 'murcottd_migration_direct_ssh_repositories'
      category: 'drainable-static-state'
      repositories: MurcottdMigrationRepository[]
    }
  | {
      code: 'murcottd_migration_direct_ssh_folder_workspaces'
      category: 'drainable-static-state'
      folderWorkspaces: MurcottdMigrationFolderWorkspace[]
    }
  | {
      code: 'murcottd_migration_direct_ssh_terminal_leases'
      category: 'live-or-unverifiable'
      terminalLeases: MurcottdMigrationTerminalLease[]
    }
  | {
      code: 'murcottd_migration_saved_port_forwards'
      category: 'client-owned-state'
      portForwards: SavedPortForward[]
    }
  | {
      code: 'murcottd_migration_dependent_state'
      category: 'client-owned-state'
      dependencies: MurcottdMigrationDependency[]
    }
  | {
      code: 'murcottd_migration_dependency_unverifiable'
      category: 'live-or-unverifiable'
      sources: MurcottdMigrationDependencyKind[]
    }

export type MurcottdMigrationPreflight = {
  targetId: string
  targetLabel: string | null
  claimable: boolean
  blockers: MurcottdMigrationBlocker[]
}
