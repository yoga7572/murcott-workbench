// The repositories that lie inside a folder, so that they can be added next to it. Only names are looked
// at here; whether one really is a repository git says when it is added.
import { lstat, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

const DEPTH = 3, MOST = 100
// The page waits twenty seconds for the answer.
const TIME = 12_000
const SKIPPED = new Set(['node_modules', '.next', 'dist', 'build', '.cache', 'vendor', '__pycache__', '.turbo', '.parcel-cache',
  '.git', '.svn', '.hg', '.jj', '.sl', '.repo', 'CVS'])

const kind = async file => stat(file).catch(() => null)
/** Whether a folder looks like a repository: a checkout, a worktree or a bare one. */
export async function looksLikeRepository(dir) {
  if (await lstat(path.join(dir, '.git')).catch(() => null)) return true
  const [head, objects, refs] = await Promise.all(['HEAD', 'objects', 'refs'].map(name => kind(path.join(dir, name))))
  return Boolean(head?.isFile() && objects?.isDirectory() && refs?.isDirectory())
}

/** → { repos: [{ path, displayName, depth }], truncated, timedOut, maxDepth, maxRepos, timeoutMs }. Links are not followed. */
export async function findNested(root, { depth: deepest = DEPTH, most = MOST, time = TIME } = {}) {
  const until = performance.now() + time, repos = [], waiting = [{ dir: root, depth: 0 }]
  const answer = more => ({ repos, truncated: false, timedOut: false, maxDepth: deepest, maxRepos: most, timeoutMs: time, ...more })
  // Level by level: a limit costs the deepest ones.
  for (let at = 0; at < waiting.length; at++) {
    const { dir, depth } = waiting[at]
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries.filter(row => row.isDirectory()).sort((a, b) => a.name < b.name ? -1 : 1)) {
      if (performance.now() >= until) return answer({ timedOut: true })
      if (SKIPPED.has(entry.name) || (depth > 0 && entry.name.startsWith('.'))) continue
      const file = path.join(dir, entry.name)
      if (await looksLikeRepository(file)) {
        if (repos.length >= most) return answer({ truncated: true })
        repos.push({ path: file, displayName: entry.name, depth: depth + 1 })
      } else if (depth + 1 < deepest) waiting.push({ dir: file, depth: depth + 1 })
    }
  }
  return answer()
}
