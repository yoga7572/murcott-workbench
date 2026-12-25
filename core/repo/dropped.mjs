// Files the person drags in from Finder. They are on this computer already, so they are copied here in
// place of being sent through the page. Only for the window's own host: a page elsewhere has other files.
import { randomUUID } from 'node:crypto'
import { constants, cp, link, lstat, mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { confine, isInside, relativePath } from './paths.mjs'
import { SAVE_PREFIX, oneAtATime, outsideGit } from './write.mjs'

const MOST_PATHS = 256, MOST_BYTES = 200 * 1024 * 1024, KEPT_FOR = 30 * 24 * 3600_000
function pathsOf(value) {
  if (!Array.isArray(value) || !value.length || value.length > MOST_PATHS ||
      value.some(file => typeof file !== 'string' || !path.isAbsolute(file) || file.includes('\0')))
    throw new RpcError('invalid_argument', 'Missing dropped files')
  return value.map(file => path.resolve(file))
}
const plain = info => info.isFile() || info.isDirectory()
// Links and devices inside a folder are left out: a link could lead anywhere once it is here.
const copy = (from, to) => cp(from, to, { recursive: true, errorOnExist: true, force: false, mode: constants.COPYFILE_FICLONE,
  filter: async file => plain(await lstat(file)) })
const absent = file => lstat(file).then(() => false, error => { if (error.code === 'ENOENT') return true; throw error })
const why = error => ({ ENOENT: 'missing', EACCES: 'permission-denied', EPERM: 'permission-denied' })[error?.code]

/** "a.txt", "a copy.txt", "a copy 2.txt", as the page names copies (desktop/src/shared/file-import/import-copy-name.ts). */
function copyName(name, turn) {
  if (!turn) return name
  const dot = name.lastIndexOf('.'), cut = dot > 0 ? dot : name.length
  return name.slice(0, cut) + (turn === 1 ? ' copy' : ' copy ' + turn) + name.slice(cut)
}
// It gets its name when it is whole, and never takes the name of something that is there.
async function settle(draft, folder, name, directory) {
  for (let turn = 0; turn < 10_000; turn++) {
    const free = copyName(name, turn), to = path.join(folder, free)
    if (!await absent(to)) continue
    if (directory) { await rename(draft, to); return free }
    try { await link(draft, to) } catch (error) {
      if (error.code === 'EEXIST') continue
      if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'].includes(error.code)) throw error
      await rename(draft, to)
      return free
    }
    await rm(draft)
    return free
  }
  throw new Error('No free name was found for ' + name)
}

/** Copies into a folder of the workspace. One answer per path, in the page's words (filesystem-import-result.ts). */
export async function importDropped(root, p) {
  const sources = pathsOf(p.paths), relative = relativePath(p.relativePath, { root: true })
  const folder = await outsideGit(root, await confine(root, relative)), shown = path.join(root, relative), results = []
  if (!(await stat(folder)).isDirectory()) throw new RpcError('not_a_directory', `${relative} is not a folder.`)
  for (const sourcePath of sources) results.push(await oneAtATime(folder, async () => {
    const draft = path.join(folder, SAVE_PREFIX + randomUUID()), name = path.basename(sourcePath)
    try {
      const info = await lstat(sourcePath)
      if (info.isSymbolicLink()) return { sourcePath, status: 'skipped', reason: 'symlink' }
      if (!plain(info) || !name || name.toLowerCase() === '.git') return { sourcePath, status: 'skipped', reason: 'unsupported' }
      if (info.isDirectory() && isInside(await realpath(sourcePath), folder))
        return { sourcePath, status: 'failed', reason: 'A folder cannot be copied into itself.' }
      await copy(sourcePath, draft)
      const given = await settle(draft, folder, name, info.isDirectory())
      return { sourcePath, status: 'imported', destPath: path.join(shown, given), kind: info.isDirectory() ? 'directory' : 'file', renamed: given !== name }
    } catch (error) {
      await rm(draft, { recursive: true, force: true }).catch(() => {})
      const reason = why(error)
      return reason ? { sourcePath, status: 'skipped', reason } : { sourcePath, status: 'failed', reason: error.message }
    }
  }))
  return { results }
}

/**
 * The paths a CLI can be given. What macOS makes only for the drag, such as the picture of a screenshot
 * that floats at the corner of the screen, is gone soon after; it is copied to `keep` and named there.
 */
export async function keepDropped(value, keep, { tmp = os.tmpdir(), now = Date.now } = {}) {
  const given = pathsOf(value), temporary = await realpath(tmp).catch(() => tmp), paths = [], failures = []
  const failed = commonReason => failures.push({ target: 'rejected', reason: 'temp-copy-failed', commonReason, pathCount: 1, byteLength: 0 })
  for (const file of given) {
    try {
      const real = await realpath(file)
      if (!keep || !isInside(temporary, real)) { paths.push(file); continue }
      const info = await stat(real)
      if (!info.isFile()) { paths.push(file); continue }
      if (info.size > MOST_BYTES) { failed('too-large'); continue }
      await mkdir(keep, { recursive: true, mode: 0o700 })
      const folder = path.join(keep, randomUUID()), to = path.join(folder, path.basename(file))
      await mkdir(folder, { mode: 0o700 })
      await copy(real, to)
      paths.push(to)
    } catch (error) { failed(why(error) ?? (error.code === 'ENOSPC' ? 'out-of-space' : 'copy-failed')) }
  }
  for (const name of keep ? await readdir(keep).catch(() => []) : []) {
    const old = path.join(keep, name)
    if (now() - (await stat(old).catch(() => null))?.mtimeMs > KEPT_FOR) await rm(old, { recursive: true, force: true }).catch(() => {})
  }
  return { paths, failures }
}
