import type {
  MurcottdMigrationCatalogPayload,
  MurcottdMigrationDormantStatePayload,
  MurcottdMigrationManifestSource
} from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type { MurcottdMigrationDependencyKind } from '../../../../../shared/murcottd-migration/murcottd-migration-preflight'
import type { PersistedState } from '../../../../../shared/murcott-profiles/persisted-state-types'
import type { TerminalScrollbackSnapshotStorage } from '../../../../pty/scrollback/terminal-scrollback-snapshots'
import { projectHostSetupProjectionFromRepos } from '../../../../../shared/project/host-setup/project-host-setup-projection'
import { isEmptyRetiredNameRegistry } from '../../../../../shared/worktree/naming/retired-name-registry'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { toMurcottdDestinationRepository } from '../../destination/murcottd-destination-catalog-projection'
import { collectMurcottdMigrationRetiredWorktreeNamespaces } from '../worktrees/murcottd-source-retired-worktree-names'
import { collectMurcottdMigrationSourceAutomationState } from '../automations/murcottd-source-automation-state'
import { collectMurcottdMigrationSourceWorkspaceSession } from '../sessions/murcottd-source-workspace-session'
import {
  createMurcottdMigrationExportScope,
  murcottdMigrationMayMoveChild,
  murcottdMigrationOwnerMatchesScope,
  unqualifyMurcottdMigrationOwnerKey
} from '../catalog/murcottd-source-scope'
import { collectMurcottdMigrationSourceClientState } from '../clients/murcottd-source-client-state'
import { inspectMurcottdSourceWorktreeMetadata } from '../worktrees/murcottd-source-worktree-metadata'
import { compareKeys } from '../catalog/murcottd-source-key-order'
import { assertNoCrossStoreLinkedWorkspaceInMove } from '../../../../../shared/worktree/lineage/cross-store-lineage-move-refusal'

export const MURCOTTD_MIGRATION_TRANSFERRED_DORMANT_KINDS = [
  'worktree-metadata',
  'worktree-lineage',
  'workspace-lineage',
  'workspace-session',
  'automation',
  'automation-run',
  'sparse-preset',
  'retired-worktree-name',
  'mobile-tab-selection',
  'ui-routing',
  'saved-port-forward'
] as const satisfies readonly MurcottdMigrationDependencyKind[]

type TransferredDormantKind = (typeof MURCOTTD_MIGRATION_TRANSFERRED_DORMANT_KINDS)[number]

export type MurcottdMigrationSourceDormantInspection = {
  payload: MurcottdMigrationDormantStatePayload
  blockedCounts: Record<TransferredDormantKind, number>
  /** Session blockers and remedies. */
  blockedSessionItems: string[]
  /** Automations that move once their in-flight run finishes. */
  runningAutomationItems: string[]
  /** Their share of `blockedCounts` and their unfinished runs: a wait, not a refusal, for a WSL move. */
  inFlightAutomations: { automations: number; runs: number; runIds: string[] }
  /** Retained on this desktop after confirmed "Move anyway". */
  leftBehindItems: string[]
  /** Automations a local WSL move carries disabled, to re-enable on the host once it commits. */
  automationsEnabledAtSource: string[]
}

/** Confirmed "Move anyway" permits retaining unsupported state; unsaved-draft blockers still apply. */
export function murcottdMigrationLeavesBehind(
  state: PersistedState,
  targetId: string | null
): boolean {
  // A local WSL move has no "Move anyway": what can't move blocks it.
  return (
    targetId !== null &&
    state.sshTargets.some(
      (target) => target.id === targetId && target.managedServerLeaveBehind !== undefined
    )
  )
}

export function collectMurcottdMigrationSourceDormantState(
  state: PersistedState,
  source: MurcottdMigrationManifestSource,
  catalog: MurcottdMigrationCatalogPayload,
  storage?: TerminalScrollbackSnapshotStorage,
  destinationEnvironmentId?: string,
  /** A WSL move's slept panes; see `projectMurcottdMigrationSessionScrollback`. */
  daemonHistoryLeaf?: (tabId: string, leafId: string) => boolean
): MurcottdMigrationSourceDormantInspection {
  const scope = createMurcottdMigrationExportScope({ source, catalog, repos: state.repos })
  assertNoCrossStoreLinkedWorkspaceInMove(state, (childKey) =>
    murcottdMigrationMayMoveChild(state, childKey, scope)
  )
  const blockedCounts = emptyBlockedCounts()
  const destinationRepos = catalog.repositories.map(toMurcottdDestinationRepository)
  const setupByRepoId = new Map(
    projectHostSetupProjectionFromRepos(destinationRepos).setups.flatMap((setup) =>
      setup.repoId ? [[setup.repoId, setup] as const] : []
    )
  )
  const metadata = inspectMurcottdSourceWorktreeMetadata(state, scope)
  blockedCounts['worktree-metadata'] = metadata.blockedCount
  const worktreeMeta = uniqueDestinationRows(
    metadata.rows.flatMap(({ sourceKey, meta }) => {
      const worktreeId = unqualifyMurcottdMigrationOwnerKey(sourceKey)
      const setup = setupByRepoId.get(getRepoIdFromWorktreeId(worktreeId))
      return [
        {
          sourceKey,
          worktreeId,
          meta: {
            ...structuredClone(meta),
            ...(setup ? { projectId: setup.projectId, projectHostSetupId: setup.id } : {}),
            hostId: 'local' as const
          }
        }
      ]
    }),
    (entry) => entry.worktreeId,
    () => (blockedCounts['worktree-metadata'] += 1)
  )
  const worktreeLineage = uniqueDestinationRows(
    Object.entries(state.worktreeLineageById).flatMap(([sourceKey, lineage]) => {
      const touches = [sourceKey, lineage.worktreeId, lineage.parentWorktreeId].some((value) =>
        murcottdMigrationOwnerMatchesScope(value, scope)
      )
      if (!touches) {
        return []
      }
      const worktreeId = unqualifyMurcottdMigrationOwnerKey(sourceKey)
      if (worktreeId !== lineage.worktreeId) {
        blockedCounts['worktree-lineage'] += 1
        return []
      }
      // Cross-host history belongs to the desktop and stays in its retained source profile.
      if (
        !murcottdMigrationOwnerMatchesScope(lineage.worktreeId, scope) ||
        !murcottdMigrationOwnerMatchesScope(lineage.parentWorktreeId, scope)
      ) {
        return []
      }
      return [{ sourceKey, worktreeId, lineage: structuredClone(lineage) }]
    }),
    (entry) => entry.worktreeId,
    () => (blockedCounts['worktree-lineage'] += 1)
  )
  const workspaceLineage = uniqueDestinationRows(
    Object.entries(state.workspaceLineageByChildKey).flatMap(([sourceKey, lineage]) => {
      const touches = [sourceKey, lineage.childWorkspaceKey, lineage.parentWorkspaceKey].some(
        (value) => murcottdMigrationOwnerMatchesScope(value, scope)
      )
      if (!touches) {
        return []
      }
      const childWorkspaceKey = unqualifyMurcottdMigrationOwnerKey(sourceKey)
      if (childWorkspaceKey !== lineage.childWorkspaceKey) {
        blockedCounts['workspace-lineage'] += 1
        return []
      }
      if (
        !murcottdMigrationOwnerMatchesScope(lineage.childWorkspaceKey, scope) ||
        !murcottdMigrationOwnerMatchesScope(lineage.parentWorkspaceKey, scope)
      ) {
        return []
      }
      return [
        {
          sourceKey,
          childWorkspaceKey,
          lineage: {
            ...structuredClone(lineage),
            childInstanceId: lineage.childInstanceId ?? null,
            parentInstanceId: lineage.parentInstanceId ?? null
          }
        }
      ]
    }),
    (entry) => entry.childWorkspaceKey,
    () => (blockedCounts['workspace-lineage'] += 1)
  )
  // Bare repo IDs shared across hosts cannot prove ownership.
  const ownedRepoIds = [...scope.repoIds].filter((repoId) => !scope.sharedRepoIds.has(repoId))
  const sparsePresets = ownedRepoIds
    .flatMap((repoId) => state.sparsePresetsByRepo[repoId] ?? [])
    .map((preset) => structuredClone(preset))
    .sort((left, right) =>
      compareKeys(`${left.repoId}\0${left.id}`, `${right.repoId}\0${right.id}`)
    )
  const retiredWorktreeNames = ownedRepoIds
    .flatMap((repoId) => {
      const registry = state.retiredWorktreeNamesByRepo?.[repoId]
      return registry && !isEmptyRetiredNameRegistry(registry)
        ? [{ repoId, registry: structuredClone(registry) }]
        : []
    })
    .sort((left, right) => compareKeys(left.repoId, right.repoId))
  const leaveBehind = murcottdMigrationLeavesBehind(state, scope.targetId)
  const workspaceSession = collectMurcottdMigrationSourceWorkspaceSession(
    state,
    source,
    catalog,
    storage,
    leaveBehind,
    daemonHistoryLeaf
  )
  const blockedSessionItems = [...workspaceSession.blockedItems]
  const automationState = collectMurcottdMigrationSourceAutomationState(state, source, catalog)
  blockedCounts.automation = automationState.blockedAutomationCount
  blockedCounts['automation-run'] = automationState.blockedRunCount
  const clientState = collectMurcottdMigrationSourceClientState(
    state,
    source,
    catalog,
    destinationEnvironmentId,
    workspaceSession.payload
  )
  blockedCounts['saved-port-forward'] = clientState.blockedCounts['saved-port-forward']
  const leftBehindItems = [...workspaceSession.leftBehindItems]
  const duplicateCloses = Array.from(
    { length: clientState.blockedCount },
    () => 'a browser page close saved twice'
  )
  // Duplicate closes stay behind; unsaved drafts still block even after "Move anyway".
  ;(leaveBehind ? leftBehindItems : blockedSessionItems).push(...duplicateCloses)
  blockedCounts['workspace-session'] = blockedSessionItems.length
  if (leaveBehind) {
    // These rows are excluded already; saved port conflicts are checked by the server.
    for (const kind of MURCOTTD_MIGRATION_TRANSFERRED_DORMANT_KINDS) {
      if (
        kind !== 'workspace-session' &&
        kind !== 'saved-port-forward' &&
        blockedCounts[kind] > 0
      ) {
        leftBehindItems.push(`${blockedCounts[kind]} saved ${kind} record(s)`)
        blockedCounts[kind] = 0
      }
    }
  }
  return {
    payload: {
      version: 1,
      worktreeMeta: worktreeMeta.sort((left, right) =>
        compareKeys(left.worktreeId, right.worktreeId)
      ),
      worktreeLineage: worktreeLineage.sort((left, right) =>
        compareKeys(left.worktreeId, right.worktreeId)
      ),
      workspaceLineage: workspaceLineage.sort((left, right) =>
        compareKeys(left.childWorkspaceKey, right.childWorkspaceKey)
      ),
      sparsePresets,
      retiredWorktreeNames,
      retiredWorktreeNamespaces: collectMurcottdMigrationRetiredWorktreeNamespaces(state, catalog),
      ...(workspaceSession.payload ? { workspaceSession: workspaceSession.payload } : {}),
      ...(workspaceSession.snapshots.length > 0
        ? { terminalScrollbackSnapshots: workspaceSession.snapshots }
        : {}),
      ...(automationState.automations.length > 0
        ? { automations: automationState.automations }
        : {}),
      ...(automationState.automationRuns.length > 0
        ? { automationRuns: automationState.automationRuns }
        : {}),
      ...(clientState.payload ? { clientState: clientState.payload } : {})
    },
    blockedCounts,
    blockedSessionItems,
    runningAutomationItems: leaveBehind
      ? []
      : automationState.runningAutomationNames.map(
          (name) => `${name} is running; wait for it to finish, then connect again`
        ),
    inFlightAutomations: leaveBehind
      ? { automations: 0, runs: 0, runIds: [] }
      : automationState.inFlight,
    leftBehindItems,
    automationsEnabledAtSource: automationState.enabledAtSourceIds
  }
}

export function emptyDormantPayload(): MurcottdMigrationDormantStatePayload {
  return {
    version: 1,
    worktreeMeta: [],
    worktreeLineage: [],
    workspaceLineage: [],
    sparsePresets: [],
    retiredWorktreeNames: [],
    retiredWorktreeNamespaces: []
  }
}

function uniqueDestinationRows<T>(
  rows: T[],
  key: (row: T) => string,
  onDuplicate: () => void
): T[] {
  const unique = new Map<string, T>()
  const duplicates = new Set<string>()
  for (const row of rows) {
    const rowKey = key(row)
    if (duplicates.has(rowKey)) {
      onDuplicate()
    } else if (unique.has(rowKey)) {
      unique.delete(rowKey)
      duplicates.add(rowKey)
      onDuplicate()
    } else {
      unique.set(rowKey, row)
    }
  }
  return [...unique.values()]
}

function emptyBlockedCounts(): Record<TransferredDormantKind, number> {
  return {
    'worktree-metadata': 0,
    'worktree-lineage': 0,
    'workspace-lineage': 0,
    'workspace-session': 0,
    automation: 0,
    'automation-run': 0,
    'sparse-preset': 0,
    'retired-worktree-name': 0,
    'mobile-tab-selection': 0,
    'ui-routing': 0,
    'saved-port-forward': 0
  }
}
