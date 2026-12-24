// What deleting a workspace would lose besides uncommitted changes: files git ignores (a local .env) that
// the project's own folder has no equal copy of, and commits that were never pushed.
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { unpushed } from './merged.mjs'

const MOST = 200, COMPARED = 4 * 1024 * 1024, TIME = 6000
// Made again by the tools that made them.
const REMADE = new Set(['node_modules', '.next', '.nuxt', '.cache', '.turbo', '.parcel-cache', '.venv', 'venv', '__pycache__', '.pytest_cache',
  '.mypy_cache', '.ruff_cache', '.gradle', '.svelte-kit', '.vite', 'dist', 'build', 'out', 'target', 'coverage', '.pnpm-store', '.yarn'])
// A file that only happens to have such a name counts.
const remade = file => file.split('/').slice(0, -1).some(part => REMADE.has(part)) || /(^|\/)\.DS_Store$|\.(pyc|pyo|tsbuildinfo|log)$/.test(file)

async function isLost(root, main, file) {
  const at = path.join(root, file), info = await lstat(at)
  // A link is taken away without touching where it leads.
  if (info.isSymbolicLink()) return false
  const other = await lstat(path.join(main, file)).catch(() => null)
  if (info.isDirectory()) return other?.isDirectory() ? null : true
  if (!info.isFile()) return false
  if (!other?.isFile() || other.size !== info.size) return true
  if (info.size > COMPARED) return null
  const [a, b] = await Promise.all([readFile(at), readFile(path.join(main, file))])
  return !a.equals(b)
}

/** `complete: false` when something could not be told, so more may be lost. */
export async function atRisk(git, root, main, { signal } = {}) {
  const until = performance.now() + TIME, paths = []
  const [listed, commits] = await Promise.all([
    git(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory', '--no-empty-directory'], { signal }).catch(() => null),
    unpushed(git, root).catch(() => null)])
  let complete = listed?.code === 0, count = 0
  for (const file of complete ? listed.stdout.split('\0').filter(name => name && !remade(name)) : []) {
    if (performance.now() >= until) { complete = false; break }
    const lost = await isLost(root, main, file).catch(() => null)
    if (lost === null) complete = false
    else if (lost) { count++; paths.push(file) }
  }
  const first = file => /(^|\/)\.env[^/]*\/?$/.test(file) ? 0 : 1
  paths.sort((a, b) => first(a) - first(b) || a.split('/').length - b.split('/').length || (a < b ? -1 : 1))
  return { count, samplePaths: paths.slice(0, 3), paths: paths.slice(0, MOST), complete, ...(commits?.count ? { unpushed: commits } : {}) }
}
