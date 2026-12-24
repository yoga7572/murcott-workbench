import type { MurcottdMigrationManifest } from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import {
  MURCOTTD_MIGRATION_DEPENDENCY_KINDS,
  type MurcottdMigrationDependencyKind
} from '../../../../../shared/murcottd-migration/murcottd-migration-preflight'
import type { PersistedState } from '../../../../../shared/murcott-profiles/persisted-state-types'
import type { TerminalScrollbackSnapshotStorage } from '../../../../pty/scrollback/terminal-scrollback-snapshots'
import {
  inspectMurcottdMigrationSourceSessions,
  type MurcottdMigrationSourceSessionInspection
} from './murcottd-source-session-dependencies'
import {
  collectMurcottdMigrationSourceDormantState,
  murcottdMigrationLeavesBehind
} from '../dormancy/murcottd-source-dormant-state'
import {
  createMurcottdMigrationSourceScope,
  murcottdMigrationOwnerMatchesScope,
  murcottdMigrationPartitionScope,
  type MurcottdMigrationSourceScope
} from '../catalog/murcottd-source-scope'
import { paneBelongsToTabs } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'

export type MurcottdMigrationSourceDependencyCensus = {
  totalCount: number
  counts: Record<MurcottdMigrationDependencyKind, number>
  /** Blocker names and remedies where available. */
  names?: Partial<Record<MurcottdMigrationDependencyKind, string[]>>
}

export function collectMurcottdMigrationUntransferredDependencyCensus(
  state: PersistedState,
  manifest: MurcottdMigrationManifest,
  storage?: TerminalScrollbackSnapshotStorage
): MurcottdMigrationSourceDependencyCensus {
  const scope = createMurcottdMigrationSourceScope({
    source: manifest.source,
    catalog: manifest.payload,
    repos: state.repos
  })
  const sessions = inspectMurcottdMigrationSourceSessions(state, {
    hostId: scope.hostId,
    ownerMatches: (ownerKey, partitionHostId) =>
      murcottdMigrationOwnerMatchesScope(
        ownerKey,
        murcottdMigrationPartitionScope(scope, partitionHostId)
      )
  })
  const dormant = collectMurcottdMigrationSourceDormantState(
    state,
    manifest.source,
    manifest.payload,
    storage,
    manifest.destinationEnvironmentId
  )
  const counts: Record<MurcottdMigrationDependencyKind, number> = {
    ...dormant.blockedCounts,
    'terminal-lease': state.sshRemotePtyLeases.filter(
      (lease) => lease.targetId === scope.targetId && lease.state !== 'terminated'
    ).length,
    // Retained recoveries can stay behind; the terminal gate still requires exit.
    'terminal-recovery': murcottdMigrationLeavesBehind(state, scope.targetId)
      ? 0
      : countTerminalRecoveryState(state, scope, sessions)
  }
  return {
    counts,
    totalCount: MURCOTTD_MIGRATION_DEPENDENCY_KINDS.reduce(
      (total, kind) => total + counts[kind],
      0
    ),
    names: {
      ...(dormant.blockedSessionItems.length > 0
        ? { 'workspace-session': dormant.blockedSessionItems }
        : {}),
      ...(dormant.runningAutomationItems.length > 0
        ? { 'automation-run': dormant.runningAutomationItems }
        : {})
    }
  }
}

// The terminal gate proves recovery leases exited; hook aliases add no independent terminal ownership.
function countTerminalRecoveryState(
  state: PersistedState,
  scope: MurcottdMigrationSourceScope,
  sessions: MurcottdMigrationSourceSessionInspection
): number {
  return state.migrationUnsupportedPtyEntries.filter(
    (entry) =>
      murcottdMigrationOwnerMatchesScope(entry.worktreeId, scope) ||
      (entry.tabId ? sessions.tabIds.has(entry.tabId) : false) ||
      sessions.ptyIds.has(entry.ptyId) ||
      (entry.paneKey ? paneBelongsToTabs(entry.paneKey, sessions.tabIds) : false)
  ).length
}
