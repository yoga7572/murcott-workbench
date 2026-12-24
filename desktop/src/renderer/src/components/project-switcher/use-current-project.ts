import { useMemo } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useProjectHostSetupProjection } from '@/store/projects/use-project-host-setup-projection'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getIndexedWorktreesById } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../shared/sidebar-list/sections/project-section-grouping'
import { getProjectGroupingSettings } from '../../../../shared/project/grouping/project-grouping-settings'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import type { Repo } from '../../../../shared/repository/repo-types'

/** The project of the workspace in front, also while a sidebar filter hides it; null in a bot's chat. */
export function useCurrentProject(): {
  workspaceId: string | null
  project: { key: string; name: string; repo: Repo } | null
} {
  const activeWorkspaceKey = useAppStoreKey('activeWorkspaceKey')
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const workspaceId = getActiveSidebarWorkspaceId(activeWorkspaceKey, activeWorktreeId)
  const repoId = useAppStore((state) => {
    const copies = workspaceId
      ? getIndexedWorktreesById(selectWorktreesByRepo(state), workspaceId)
      : []
    return (copies.find((copy) => copy.hostId === hostId) ?? copies[0])?.repoId ?? null
  })
  const repos = useAppStoreKey('repos')
  const settings = useAppStoreKey('settings')
  const projection = useProjectHostSetupProjection()
  const groupingIndex = useMemo(
    () =>
      buildProjectGroupingIndex({
        projects: projection.projects,
        projectHostSetups: projection.setups,
        groupingSettings: getProjectGroupingSettings(settings)
      }),
    [projection, settings]
  )
  const grouping = repoId
    ? getProjectGroupingForRepo(repoId, getIndexedRepoMap(repos), groupingIndex)
    : null
  return {
    workspaceId,
    project: grouping?.repo
      ? { key: grouping.key, name: grouping.label, repo: grouping.repo }
      : null
  }
}
