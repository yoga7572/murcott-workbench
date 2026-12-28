// Reconcile a workspace that the page saw disappear from git's list.
import { lstat, stat } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { isPlain, listGitWorktrees, splitWorktreeId } from './worktrees.mjs'

// Absence is only evidence when the containing directory is still accessible.
async function keepReason(folder) {
  try {
    await lstat(folder)
    return 'The path is still present.'
  } catch (error) {
    if (error.code !== 'ENOENT') return 'Cannot inspect the path (' + (error.code ?? 'unknown') + ').'
  }
  try {
    if (!(await stat(path.dirname(folder))).isDirectory()) return 'The parent is not a directory.'
  } catch (error) { return 'Cannot inspect the parent (' + (error.code ?? 'unknown') + ').' }
  return null
}

export function missingTerminals({ findRepo, inspect, git, vacate }) {
  return async p => {
    const repo = findRepo(p?.repo), ids = p?.worktreeIds
    if (!Array.isArray(ids) || ids.length > 10000 || !ids.every(id => typeof id === 'string' && id.trim()))
      throw new RpcError('invalid_argument', 'Expected at most 10000 non-empty worktree ids.')
    if (p.connectionId != null) throw new RpcError('repo_not_found', 'This host only knows local projects.')
    const stoppedWorktreeIds = [], kept = []
    if (isPlain(repo)) return { stoppedWorktreeIds }
    if ((await inspect(repo.path)).root !== repo.path)
      throw new RpcError('not_a_git_repository', 'Not a valid git repository: ' + repo.path)
    const listed = new Set((await listGitWorktrees(git, repo.path)).map(row => row.path))
    for (const id of new Set(ids)) {
      const named = splitWorktreeId(id)
      if (named?.repoId !== repo.id || !path.isAbsolute(named.path) || listed.has(named.path)) continue
      const reason = await keepReason(named.path)
      if (reason) { kept.push(named.path + ': ' + reason); continue }
      try {
        const held = await vacate(id)
        try { held.forget() } finally { held.release() }
        stoppedWorktreeIds.push(id)
      } catch (error) { kept.push(named.path + ': ' + (error?.message ?? String(error))) }
    }
    if (kept.length) throw new RpcError('terminals_kept', kept.join('\n'))
    return { stoppedWorktreeIds }
  }
}
