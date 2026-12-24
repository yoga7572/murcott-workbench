// The page's own folder picker: one directory at a time, names only.
import { lstat, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { sortEntries } from './files.mjs'

const refusals = { ENOENT: 'does not exist', ENOTDIR: 'is not a folder', EACCES: 'cannot be opened: permission denied',
  EPERM: 'cannot be opened: permission denied' }

function resolvePath(value, home) {
  const text = value.trim() || '~'
  if (text.includes('\0')) throw new RpcError('invalid_path', 'Path cannot contain null bytes')
  if (text === '~') return home
  return path.resolve(home, text.startsWith('~/') ? text.slice(2) : text)
}
async function hasGitMarker(dir) {
  try { const marker = await lstat(path.join(dir, '.git')); return marker.isDirectory() || marker.isFile() }
  catch { return false }
}
// A link to a folder opens like a folder; a broken one is listed as a file.
async function isDirectory(dir, entry) {
  if (!entry.isSymbolicLink()) return entry.isDirectory()
  try { return (await stat(path.join(dir, entry.name))).isDirectory() } catch { return false }
}

/** `markGitRepos` is asked for, never assumed: looking inside every child of the home folder makes macOS
 *  ask the user for access to Documents, Desktop and Downloads. */
export async function browseDirectory(value, home, { markGitRepos = false } = {}) {
  const dir = resolvePath(typeof value === 'string' ? value : '', home)
  let found
  try { found = await readdir(dir, { withFileTypes: true }) }
  catch (error) { throw new RpcError('path_unavailable', dir + ' ' + (refusals[error.code] ?? 'cannot be read')) }
  const entries = []
  // In batches, so a folder with thousands of children does not open thousands of files at once.
  for (let at = 0; at < found.length; at += 32) {
    entries.push(...await Promise.all(found.slice(at, at + 32).map(async entry => {
      const folder = await isDirectory(dir, entry)
      return { name: entry.name, isDirectory: folder, isSymlink: entry.isSymbolicLink(),
        ...(markGitRepos && folder && await hasGitMarker(path.join(dir, entry.name)) ? { isGitRepo: true } : {}) }
    })))
  }
  return { resolvedPath: dir, entries: sortEntries(entries), pathFlavor: 'posix',
    ...(markGitRepos ? { isGitRepo: await hasGitMarker(dir) } : {}) }
}
