import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { computeUnmountedSidebarRows } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { jumpToWorktreeFromSidebar } from '@/lib/workspace/activation/worktree-jump-navigation'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { getProjectHostSetupProjectionFromState } from '@/store/projects/project-host-setup-selector'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getProjectGroupingSettings } from '../../../../shared/project/grouping/project-grouping-settings'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '../../../../shared/sidebar-list/sections/project-section-grouping'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'

export type SwitcherProject = {
  /** The project's header row in the left sidebar. */
  key: string
  name: string
  repo: Repo
  workspaces: readonly Worktree[]
}

/** The left sidebar's own projects in its own order, whatever is folded, pinned or grouped there now. */
export function listSwitcherProjects(): SwitcherProject[] {
  const state = useAppStore.getState()
  const rows = computeUnmountedSidebarRows(new Set(), {
    ...state,
    groupBy: 'repo',
    settings: state.settings && { ...state.settings, showPinnedWorktreesInGroups: true }
  })
  const projects = new Map<string, SwitcherProject & { workspaces: Worktree[] }>()
  let section: (SwitcherProject & { workspaces: Worktree[] }) | undefined
  for (const row of rows) {
    if (row.type === 'header') {
      section = undefined
      if (row.repo && row.icon.kind === 'project') {
        // A project on several hosts has a header under each of them.
        section = projects.get(row.key) ?? {
          key: row.key,
          name: row.label ?? row.repo.displayName,
          repo: row.repo,
          workspaces: []
        }
        projects.set(row.key, section)
      }
    } else if (row.type === 'item' && section) {
      const identity = getWorktreeHostIdentity(row.worktree)
      if (!section.workspaces.some((known) => getWorktreeHostIdentity(known) === identity)) {
        section.workspaces.push(row.worktree)
      }
    }
  }
  return [...projects.values()]
}

const comparable = (text: string): string => text.trim().normalize('NFC').toLowerCase()

export function filterSwitcherProjects(
  projects: readonly SwitcherProject[],
  query: string
): SwitcherProject[] {
  const wanted = comparable(query)
  return projects.filter((project) => comparable(project.name).includes(wanted))
}

/** Every project's name, also of those a filter keeps out of the sidebar. */
export function listProjectNames(): string[] {
  const state = useAppStore.getState()
  const { projects, setups } = getProjectHostSetupProjectionFromState(state)
  const groupingIndex = buildProjectGroupingIndex({
    projects,
    projectHostSetups: setups,
    groupingSettings: getProjectGroupingSettings(state.settings)
  })
  const repoMap = getIndexedRepoMap(state.repos)
  return state.repos.map((repo) => getProjectGroupingForRepo(repo.id, repoMap, groupingIndex).label)
}

export const hasProjectNamed = (names: readonly string[], name: string): boolean =>
  names.some((known) => comparable(known) === comparable(name))

/** Show the same destination the terminal area will actually open. */
export function switcherTarget(
  { workspaces }: SwitcherProject,
  visits: Readonly<Record<string, number>> | undefined
): Worktree | undefined {
  let target: Worktree | undefined
  for (const workspace of workspaces) {
    const visitedAt = getWorktreeVisitTimestamp(visits, workspace) ?? 0
    if (!target || visitedAt > (getWorktreeVisitTimestamp(visits, target) ?? 0)) {
      target = workspace
    }
  }
  return target
}

export function openSwitcherProject(project: SwitcherProject): void {
  const target = switcherTarget(project, useAppStore.getState().lastVisitedAtByWorktreeId)
  if (target) {
    jumpToWorktreeFromSidebar(
      target.id,
      target.hostId ? { executionHostId: target.hostId } : undefined
    )
    return
  }
  appStoreActions.setSidebarOpen(true)
  appStoreActions.revealSidebarRow(project.key)
}
