import type {
  MurcottdMigrationCatalogPayload,
  MurcottdMigrationManifestSource
} from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type { PersistedState } from '../../../../../shared/murcott-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { MurcottdMigrationTerminalScrollbackSnapshot } from '../../../../../shared/murcottd-migration/murcottd-migration-scrollback'
import {
  extractSessionOwnersForTransfer,
  hasTransferredSessionState
} from '../../../../murcott-profiles/project-transfer/profile-session-owner-transfer'
import type { TerminalScrollbackSnapshotStorage } from '../../../../pty/scrollback/terminal-scrollback-snapshots'
import {
  createMurcottdMigrationExportScope,
  murcottdMigrationOwnerMatchesScope,
  murcottdMigrationPartitionScope,
  unqualifyMurcottdMigrationOwnerKey
} from '../catalog/murcottd-source-scope'
import {
  collectUnsupportedSessionItems,
  projectDormantSessionFocus,
  projectMainOwnedSshMigrationFocus,
  projectSessionToDestination,
  isUnsavedDraftItem,
  transferableSleepingAgentSession,
  worktreeLabel
} from './murcottd-source-workspace-session-eligibility'
import { withoutLeftBehindSessionRows } from './murcottd-source-left-behind-session-rows'
import {
  collectOwnedTerminalTabIds,
  dropMurcottdMigrationTerminalBindings
} from './murcottd-source-workspace-session-layout'
import { mergeSessionFragments } from './murcottd-source-workspace-session-fragments'
import {
  desktopDrafts,
  resolveCopiesForHost,
  type SessionFragment
} from './murcottd-source-session-copy-resolution'
import { withoutMurcottdMigrationDrafts } from '../worktrees/murcottd-source-draft-rename'
import { hasClosedTerminalTabRecord } from '../../../../../shared/workspace-layout/terminal-surfaces/closed-terminal-tab-tombstones'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../../shared/workspace/identity/workspace-scope'
import { murcottdMigrationSessionPartitions } from './murcottd-source-session-partitions'
import { collectDuplicateMurcottdMigrationSessionIdentities } from './murcottd-source-duplicate-session-identities'
import {
  hasDuplicateMurcottdMigrationScrollbackDescriptors,
  projectMurcottdMigrationSessionScrollback
} from '../scrollback/murcottd-source-scrollback-state'

export type MurcottdMigrationSourceWorkspaceSessionInspection = {
  payload: WorkspaceSessionState | undefined
  snapshots: MurcottdMigrationTerminalScrollbackSnapshot[]
  /** Blocker names and remedies. */
  blockedItems: string[]
  /** Retained on this desktop after confirmed "Move anyway". */
  leftBehindItems: string[]
}

const UNREADABLE_SESSION = 'saved tabs Murcott could not read'

/** Unrecognized session shapes block the move rather than failing connection. */
export function collectMurcottdMigrationSourceWorkspaceSession(
  state: PersistedState,
  source: MurcottdMigrationManifestSource,
  catalog: MurcottdMigrationCatalogPayload,
  storage?: TerminalScrollbackSnapshotStorage,
  leaveBehind = false,
  daemonHistoryLeaf?: (tabId: string, leafId: string) => boolean
): MurcottdMigrationSourceWorkspaceSessionInspection {
  let collected: MurcottdMigrationSourceWorkspaceSessionInspection
  try {
    collected = collectWorkspaceSession(
      state,
      source,
      catalog,
      storage,
      leaveBehind,
      daemonHistoryLeaf
    )
  } catch (error) {
    console.warn('[migration] Unreadable workspace session blocks the move:', error)
    collected = {
      payload: undefined,
      snapshots: [],
      blockedItems: [UNREADABLE_SESSION],
      leftBehindItems: []
    }
  }
  if (!leaveBehind || collected.blockedItems.length === 0) {
    return collected
  }
  // "Move anyway" can retain sessions, but desktop drafts would lose their copy and must still block.
  const drafts = desktopDrafts(state, source, catalog)
  return drafts.length > 0 || collected.blockedItems.includes(UNREADABLE_SESSION)
    ? { ...collected, blockedItems: drafts.length > 0 ? drafts : collected.blockedItems }
    : {
        payload: undefined,
        snapshots: [],
        blockedItems: [],
        leftBehindItems: [...collected.leftBehindItems, ...collected.blockedItems]
      }
}

function collectWorkspaceSession(
  state: PersistedState,
  source: MurcottdMigrationManifestSource,
  catalog: MurcottdMigrationCatalogPayload,
  storage: TerminalScrollbackSnapshotStorage | undefined,
  leaveBehind: boolean,
  daemonHistoryLeaf: ((tabId: string, leafId: string) => boolean) | undefined
): MurcottdMigrationSourceWorkspaceSessionInspection {
  const sourceScope = createMurcottdMigrationExportScope({ source, catalog, repos: state.repos })
  const fragments: SessionFragment[] = []
  const blockedItems: string[] = []
  const leftBehindItems: string[] = []
  const partitions = murcottdMigrationSessionPartitions(state, sourceScope).map(
    ([partitionId, saved]) => {
      const scope = murcottdMigrationPartitionScope(sourceScope, partitionId)
      // Only host-partition rows retain a copy after the move; desktop drafts cannot stay behind.
      const session = withoutLeftBehindSessionRows(saved, scope, leaveBehind, {
        leaveDrafts: partitionId !== LOCAL_EXECUTION_HOST_ID
      })
      return {
        saved,
        session,
        scope,
        terminalTabIds: collectOwnedTerminalTabIds(session, scope)
      }
    }
  )
  const sourceTerminalTabIds = new Set(
    partitions.flatMap(({ terminalTabIds }) => [...terminalTabIds])
  )
  const hasSourceHostPartition = partitions.some(
    ({ scope }) => scope.partitionHostId === scope.hostId
  )
  for (const { saved, session, scope, terminalTabIds } of partitions) {
    const sourceHostPartition = scope.partitionHostId === scope.hostId
    const unsupported = collectUnsupportedSessionItems(
      session,
      scope,
      sourceHostPartition,
      terminalTabIds,
      sourceTerminalTabIds
    )
    if (leaveBehind) {
      // Retained rows no longer block, but unsaved desktop drafts still do.
      const kept = new Set(unsupported.filter(isUnsavedDraftItem))
      blockedItems.push(...kept)
      leftBehindItems.push(
        ...collectUnsupportedSessionItems(
          withoutLeftBehindSessionRows(saved, scope),
          scope,
          sourceHostPartition,
          terminalTabIds,
          sourceTerminalTabIds
        ).filter((item) => !kept.has(item))
      )
    } else {
      blockedItems.push(...unsupported)
    }
    const fragment = extractSessionOwnersForTransfer(session, {
      mapOwnerKey: (ownerKey) =>
        murcottdMigrationOwnerMatchesScope(ownerKey, scope)
          ? unqualifyMurcottdMigrationOwnerKey(ownerKey)
          : null,
      mapWorktreeId: unqualifyMurcottdMigrationOwnerKey,
      projectSessionFocus:
        sourceHostPartition && scope.partitionHostId === LOCAL_EXECUTION_HOST_ID
          ? ({ source, transferred, terminalTabIds }) =>
              projectDormantSessionFocus(source, transferred, scope, terminalTabIds)
          : undefined,
      projectSleepingAgentSession: (record) =>
        transferableSleepingAgentSession(record, session, scope, terminalTabIds)
          ? {
              ...structuredClone(record),
              worktreeId: unqualifyMurcottdMigrationOwnerKey(record.worktreeId),
              connectionId: null
            }
          : null
    })
    const useLocalSshFocus = scope.partitionHostId !== LOCAL_EXECUTION_HOST_ID
    if (!sourceHostPartition || useLocalSshFocus) {
      // Global client focus lives on `local`; clear any partition copy before projecting local focus.
      fragment.activeWorktreeId = null
      delete fragment.activeWorkspaceKey
      if (sourceHostPartition) {
        projectMainOwnedSshMigrationFocus(
          state.workspaceSession,
          fragment,
          scope,
          sourceTerminalTabIds
        )
      } else if (!hasSourceHostPartition && scope.partitionHostId === LOCAL_EXECUTION_HOST_ID) {
        projectMainOwnedSshMigrationFocus(
          state.workspaceSession,
          fragment,
          murcottdMigrationPartitionScope(sourceScope, sourceScope.hostId),
          sourceTerminalTabIds
        )
      }
    }
    dropMurcottdMigrationTerminalBindings(fragment)
    if (hasTransferredSessionState(fragment)) {
      const projected = projectMurcottdMigrationSessionScrollback(
        projectSessionToDestination(fragment, scope),
        storage,
        leaveBehind,
        daemonHistoryLeaf
      )
      blockedItems.push(...projected.blockedItems)
      leftBehindItems.push(...projected.leftBehindItems)
      fragments.push({
        session: projected.session,
        snapshots: projected.snapshots,
        local: scope.partitionHostId === LOCAL_EXECUTION_HOST_ID,
        sourceHost: sourceHostPartition
      })
    }
  }
  if (blockedItems.length > 0 || fragments.length === 0) {
    return { payload: undefined, snapshots: [], blockedItems, leftBehindItems }
  }
  const closedTabIds = new Set(
    partitions.flatMap(({ session }) =>
      Object.keys(session.closedTerminalTabTombstonesByTabId ?? {}).filter((tabId) =>
        hasClosedTerminalTabRecord(session.closedTerminalTabTombstonesByTabId, tabId)
      )
    )
  )
  let merged = mergeSessionFragments(
    fragments.map((fragment) => fragment.session),
    closedTabIds
  )
  let moving = fragments
  if (!merged.session && leaveBehind) {
    // Prefer the host copy as the app does, while preserving desktop drafts.
    const conflicting = new Set(merged.conflicts.map(normalizeWorkspaceSessionKeyToWorkspaceId))
    const resolved = resolveCopiesForHost(fragments, conflicting)
    if (resolved.clashingDrafts.length > 0) {
      return {
        payload: undefined,
        snapshots: [],
        blockedItems: resolved.clashingDrafts,
        leftBehindItems
      }
    }
    leftBehindItems.push(
      ...merged.conflicts.map(
        (ownerKey) => `this desktop's other copy of the tabs in ${worktreeLabel(ownerKey)}`
      )
    )
    moving = resolved.fragments
    merged = mergeSessionFragments(
      moving.map((fragment) => fragment.session),
      closedTabIds
    )
  }
  const snapshots = moving.flatMap((fragment) => fragment.snapshots)
  if (merged.session && hasDuplicateMurcottdMigrationScrollbackDescriptors(snapshots)) {
    return {
      payload: undefined,
      snapshots: [],
      blockedItems: ['terminal history saved twice for one pane'],
      leftBehindItems
    }
  }
  const duplicates = merged.session
    ? collectDuplicateMurcottdMigrationSessionIdentities(merged.session)
    : []
  if (duplicates.length > 0) {
    return { payload: undefined, snapshots: [], blockedItems: duplicates, leftBehindItems }
  }
  // Keep draft contents desktop-side; commit retargets their records to the server.
  return merged.session
    ? {
        payload: withoutMurcottdMigrationDrafts(merged.session),
        snapshots,
        blockedItems: [],
        leftBehindItems
      }
    : {
        payload: undefined,
        snapshots: [],
        blockedItems: merged.conflicts.map(
          (ownerKey) => `two different saved copies of the tabs in ${worktreeLabel(ownerKey)}`
        ),
        leftBehindItems
      }
}
