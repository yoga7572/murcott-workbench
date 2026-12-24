// Throwing away changes that are not committed. A file git knows goes back to what is staged; one it
// does not know goes to the Trash. Git itself is asked what each path is, so a list the page read a
// while ago cannot make this touch anything else.
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { mustGit } from './git.mjs'
import { alone, change, pathList, unstageNow } from './index.mjs'
import { confine, isMissing } from './paths.mjs'
import { parseStatus } from './status.mjs'

const peek = file => lstat(file).catch(error => { if (isMissing(error)) return null; throw error })
const bare = file => file.replace(/\/+$/, '')

/** path → { untracked, added, staged, worktree }: the rows git has for it now. */
async function changesOf(git, root) {
  const text = await mustGit(git, root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames'])
  const found = new Map()
  for (const row of parseStatus(text).entries) {
    const file = bare(row.path), entry = found.get(file) ?? {}
    if (row.conflictKind) entry.conflict = true
    else if (row.area === 'untracked') Object.assign(entry, { untracked: true, repository: row.path.endsWith('/') })
    else if (row.area === 'staged') entry.staged = row.status
    else Object.assign(entry, { worktree: row.status, submodule: Boolean(row.submodule) })
    found.set(file, entry)
  }
  return found
}

/** What stands where a file has to go back and would be lost: a file in place of a folder, or a folder with files. */
async function inTheWay(root, file) {
  const parts = file.split('/')
  for (let at = 1; at <= parts.length; at++) {
    const step = parts.slice(0, at).join('/'), info = await peek(path.join(root, step))
    if (!info) return null
    if (at < parts.length) { if (!info.isDirectory()) return step }
    else if (info.isDirectory() && (await readdir(path.join(root, step), { recursive: true, withFileTypes: true })).some(entry => !entry.isDirectory())) return step
  }
  return null
}

/** Inside `alone`. → [{ path, reason }] for what was left as it is. */
async function discardNow(git, root, files, trash) {
  const rows = await changesOf(git, root), refused = [], restore = [], away = []
  const refuse = (file, reason) => refused.push({ path: file, reason })
  for (const file of new Set(files)) {
    const row = rows.get(file)
    // Nothing is changed here (any more), so there is nothing to throw away.
    if (!row) continue
    if (row.conflict) refuse(file, `${file} has a merge conflict. Resolve it first.`)
    else if (row.repository) refuse(file, `${file} is a repository of its own. Delete it from the file list if you no longer need it.`)
    else if (row.untracked || row.worktree === 'added') away.push(file)
    else if (row.submodule && row.worktree !== 'deleted') refuse(file, `${file} is a submodule. Discard its changes inside it.`)
    else if (row.worktree) restore.push(file)
  }
  // The new files first: they may lie where an old one has to go back.
  if (away.length) {
    const places = new Map()
    for (const file of away) {
      const above = path.dirname(file)
      places.set(path.join(await confine(root, above === '.' ? '' : above), path.basename(file)), file)
    }
    const left = await trash([...places.keys()])
    for (const { file, reason } of left) refuse(places.get(file), `${places.get(file)} could not be moved to the Trash${reason ? ': ' + reason : '.'}`)
    const kept = new Set(left.map(({ file }) => places.get(file)))
    // `git add -N` left an empty entry for these.
    await change(git, root, ['rm', '--cached', '--quiet', '--force'], away.filter(file => rows.get(file).worktree === 'added' && !kept.has(file)))
  }
  const ready = []
  for (const file of restore) {
    const blocked = await inTheWay(root, file)
    if (blocked) refuse(file, `${blocked} is in the way of ${file} and would be lost. Move or delete it first.`)
    else ready.push(file)
  }
  await change(git, root, ['restore', '--worktree'], ready)
  return refused
}

export async function discard(git, root, value, trash) {
  const [file] = pathList([value])
  const [refused] = await alone(root, false, () => discardNow(git, root, [file], trash))
  if (refused) throw new RpcError('discard_refused', refused.reason)
  return { ok: true }
}

/** Everything that can be thrown away is; the rest comes back in `refused` under the names the page sent. */
export async function discardMany(git, root, values, trash) {
  const files = pathList(values)
  const refused = await alone(root, false, () => discardNow(git, root, files, trash))
  return { ok: true, refused: refused.map(({ path: file, reason }) => ({ path: values[files.indexOf(file)], reason })) }
}

/**
 * Throws away what is staged. A file that also has changes which are not staged is only unstaged, and
 * so is a deletion where a file stands again: those changes exist nowhere else.
 */
export async function discardStaged(git, root, values, trash) {
  const files = pathList(values)
  return alone(root, false, async () => {
    const rows = await changesOf(git, root), kept = new Set()
    for (const file of files) {
      const row = rows.get(file)
      if (row && (row.conflict || row.untracked || row.worktree || (row.staged === 'deleted' && await peek(path.join(root, file))))) kept.add(file)
    }
    const only = files.filter(file => rows.get(file)?.staged && !kept.has(file))
    await unstageNow(git, root, files)
    for (const { path: file } of await discardNow(git, root, only, trash)) kept.add(file)
    return { ok: true, discardedStaged: true, keptWorktreePaths: values.filter((_, at) => kept.has(files[at])) }
  })
}
