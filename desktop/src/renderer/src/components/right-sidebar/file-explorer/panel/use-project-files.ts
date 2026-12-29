import { useMemo } from 'react'
import { isThisComputerEnvironment } from '@/lib/files/os-open/this-computer-host'
import { windowBridge } from '@/web/window-bridge'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { DirCache } from '../tree/file-explorer-types'
import { getExplorerEffectiveExpanded } from '../navigation/file-explorer-display-root'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'

/** Only replace a project root link. Keep ordinary folders, remote views and the file cache intact. */
export function withProjectPages(
  project: string | null,
  environment: string | null,
  root: string | null,
  cache: Record<string, DirCache>
): { project: string | null; cache: Record<string, DirCache> } {
  if (
    !project ||
    !root ||
    !isThisComputerEnvironment(environment) ||
    !windowBridge()?.projectPages
  ) {
    return { project: null, cache }
  }
  const listing = cache[root]
  const link = listing?.children.find((row) => row.name === '.meta' && row.isSymlink)
  if (!listing || !link) {
    return { project: null, cache }
  }
  return {
    project,
    cache: {
      ...cache,
      [root]: { ...listing, children: listing.children.filter((row) => row !== link) }
    }
  }
}

/** Scoped navigation keeps the actual worktree and unchanged directory cache for all ordinary operations. */
export function useProjectFiles(
  id: string | null,
  root: string | null,
  expanded: Set<string>,
  displayRoot: string | null,
  repo: Repo | null,
  environment: string | null
): {
  effectiveExpanded: Set<string>
  tree: ReturnType<typeof useFileExplorerTree> & {
    pagesProject: string | null
    visibleCache: Record<string, DirCache>
  }
} {
  const scope = displayRoot !== root ? displayRoot : null
  const effectiveExpanded = useMemo(
    () => getExplorerEffectiveExpanded(expanded, scope),
    [expanded, scope]
  )
  const files = useFileExplorerTree(root, effectiveExpanded, id)
  const project = repo && !repo.connectionId && repo.path === root && !scope ? repo.id : null
  const { project: pagesProject, cache: visibleCache } = useMemo(
    () => withProjectPages(project, environment, root, files.dirCache),
    [project, environment, root, files.dirCache]
  )
  return { effectiveExpanded, tree: { ...files, pagesProject, visibleCache } }
}
