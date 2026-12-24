// Export and subtraction must share repo/folder host attribution or migrated rows can remain behind.
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  resolveFolderWorkspaceHost,
  type FolderWorkspaceHostState
} from '../../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../shared/repository/repo-types'

function matchesMurcottdTarget(
  candidate: string | null | undefined,
  targets: string | ReadonlySet<string>
): boolean {
  if (typeof targets === 'string') {
    return candidate === targets
  }
  return candidate !== null && candidate !== undefined && targets.has(candidate)
}

function repoMatchesMurcottdTargets(repo: Repo, targets: string | ReadonlySet<string>): boolean {
  if (matchesMurcottdTarget(repo.connectionId, targets)) {
    return true
  }
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'ssh' && matchesMurcottdTarget(host.targetId, targets)
}

export function repoBelongsToMurcottdSource(repo: Repo, targetId: string): boolean {
  return repoMatchesMurcottdTargets(repo, targetId)
}

export function repoBelongsToAnyMurcottdSource(
  repo: Repo,
  targetIds: ReadonlySet<string>
): boolean {
  return repoMatchesMurcottdTargets(repo, targetIds)
}

export function projectGroupBelongsToMurcottdSource(
  group: Pick<ProjectGroup, 'connectionId' | 'executionHostId'>,
  targetId: string
): boolean {
  if (group.connectionId === targetId) {
    return true
  }
  const host = parseExecutionHostId(group.executionHostId)
  return host?.kind === 'ssh' && host.targetId === targetId
}

export function projectGroupBelongsToAnyMurcottdSource(
  group: Pick<ProjectGroup, 'connectionId' | 'executionHostId'>,
  targetIds: ReadonlySet<string>
): boolean {
  if (matchesMurcottdTarget(group.connectionId, targetIds)) {
    return true
  }
  const host = parseExecutionHostId(group.executionHostId)
  return host?.kind === 'ssh' && targetIds.has(host.targetId)
}

/** One row's possible source owners (the predicate `murcottdSourceFolderWorkspaceIds` applies per target). */
export function murcottdSourceTargetIdsForFolder(
  state: FolderWorkspaceHostState,
  workspace: FolderWorkspace,
  groupConnection: string | null | undefined
): (string | null)[] {
  const host = resolveFolderWorkspaceHost(state, workspace.id)
  return [
    workspace.connectionId ?? groupConnection ?? null,
    host.kind === 'ssh' ? host.targetId : null
  ]
}

/** Resolve inferred folder ownership before removing repos. */
export function murcottdSourceFolderWorkspaceIds(
  state: FolderWorkspaceHostState,
  targetId: string
): Set<string> {
  const groupConnectionById = new Map(
    state.projectGroups.map((group) => [group.id, group.connectionId])
  )
  const owned = (workspace: FolderWorkspace): boolean => {
    if (
      (workspace.connectionId ?? groupConnectionById.get(workspace.projectGroupId) ?? null) ===
      targetId
    ) {
      return true
    }
    const host = resolveFolderWorkspaceHost(state, workspace.id)
    return host.kind === 'ssh' && host.targetId === targetId
  }
  return new Set(state.folderWorkspaces.filter(owned).map((workspace) => workspace.id))
}
