// Saving a file and making a new one. The bytes go to a file of our own beside it first and take its
// name in one step, so nobody ever reads half a save. Nothing outside the worktree or inside .git.
import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { access, constants, link, lstat, mkdir, open, realpath, rename, unlink } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { looksBinary, readRegular } from './files.mjs'
import { confine, isMissing, notFound, relativePath } from './paths.mjs'

export const SAVE_PREFIX = '.murcott-save-'
const invalid = message => new RpcError('invalid_argument', message)
export const denied = relative => new RpcError('path_unavailable', `Permission denied: ${relative} cannot be written.`)
// "already exists" is what the page looks for to tell a taken name from other failures.
export const taken = relative =>
  new RpcError('path_exists', `A file or folder named '${path.basename(relative)}' already exists in this location`)
const inGit = () => new RpcError('git_folder', 'Files inside .git are not changed from here.')

/** The page can hold on to a workspace that has since moved to another host. Every change says which host
 *  it is meant for; one meant for another, or for nobody in particular, is refused. */
export function meantForHere({ expectedExecutionHostId: host, expectedSshTargetId, expectedSshConnectionGeneration }) {
  const refuse = message => { throw new RpcError('host_changed', message) }
  if (typeof host !== 'string' || !host) refuse('This request does not say which computer it is meant for. Reload the window and try again.')
  if (host !== 'local') refuse('Workspace host changed; refresh and try again')
  if (expectedSshTargetId !== undefined || expectedSshConnectionGeneration !== undefined) refuse('SSH connection changed; refresh and try again')
}

/** The bits of the page's contract for files that hold here (desktop/src/shared/file-access/files-runtime-capabilities.ts). */
export const FILE_CAPABILITIES = ['files.mutation-ownership.v1', 'files.write.disk-precondition.v1', 'files.write.identical-noop.v1', 'files.pathsExist', 'files.write.staged.v1', 'files.replace-with-upload.v1']

/** A path that may be written: relative, and no part of it is git's own folder, however it is spelled. */
export function writablePath(value) {
  const relative = relativePath(value)
  if (relative.split('/').some(part => part.toLowerCase() === '.git')) throw inGit()
  return relative
}
/** The same for where the path really leads: a link may point into .git. */
export async function outsideGit(root, real) {
  writablePath(path.relative(await confine(root, ''), real) || 'root')
  return real
}

const HASH_SEEDS = [2166136261, 84696351]
/** How the page names the text it last read from disk (desktop/src/shared/file-write/disk-baseline-signature.ts). */
export function textSignature(text) {
  let [a, b] = HASH_SEEDS
  for (let at = 0; at < text.length; at++) {
    const unit = text.charCodeAt(at)
    a = Math.imul(a ^ unit, 16777619)
    b = Math.imul(b ^ unit, 1099511627)
  }
  return [a >>> 0, b >>> 0, text.length].map(part => part.toString(16)).join('-')
}

const same = (a, b) => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
const peek = (real, relative) => lstat(real).catch(error => {
  if (isMissing(error)) return null
  throw new RpcError('path_unavailable', `${relative} cannot be written (${error.code ?? 'unknown'}).`)
})

/** Where a save of `relative` lands: { real, info }, info null when there is no such file yet. */
export async function target(root, relative) {
  const parent = await confine(root, path.dirname(relative) === '.' ? '' : path.dirname(relative))
  let real = path.join(parent, path.basename(relative)), info = await peek(real, relative)
  if (info?.isSymbolicLink()) {
    // The file the link names is saved, not the link replaced. One that leads nowhere is left alone.
    real = await confine(root, relative)
    info = await peek(real, relative)
  }
  await outsideGit(root, real)
  if (info && !info.isFile()) throw new RpcError('not_a_file', `${relative} is not a file.`)
  return { real, info }
}

/** Puts `bytes` in place. False when the file is no longer the one `info` describes. */
async function replace(real, info, bytes, relative, mode) {
  const folder = path.dirname(real), draft = path.join(folder, SAVE_PREFIX + randomUUID())
  // A rename would also replace a file that is marked read-only; a save must not.
  let made = false
  try {
    if (await realpath(folder) !== folder) return false
    const before = await peek(real, relative)
    if (info ? !before || !same(before, info) : before) return false
    if (info) {
      try { await access(real, constants.W_OK) }
      catch (error) { if (isMissing(error)) return false; throw denied(relative) }
    }
    const handle = await open(draft, 'wx', info ? 0o600 : mode ?? 0o666)
    made = true
    try {
      await handle.writeFile(bytes)
      if (info || mode !== undefined) await handle.chmod(info ? info.mode & 0o7777 : mode)
      await handle.sync()
    } finally { await handle.close() }
    if (await realpath(folder) !== folder) return false
    const now = await peek(real, relative)
    if (info ? !now || !same(now, info) : now) return false
    if (!info) {
      // Unlike a rename, a link fails when the name was taken in the meantime.
      try { await link(draft, real); return true } catch (error) {
        if (error.code === 'EEXIST') return false
        if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'].includes(error.code)) throw error
      }
    }
    await rename(draft, real)
    made = false
    return true
  } catch (error) {
    if (error instanceof RpcError) throw error
    if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw denied(relative)
    if (['ENOSPC', 'EDQUOT'].includes(error.code)) throw new RpcError('disk_full', `The disk is full; ${relative} was not saved.`)
    throw new RpcError('path_unavailable', `${relative} could not be saved (${error.code ?? 'unknown'}).`)
  } finally { if (made) await unlink(draft).catch(() => {}) }
}

// Two saves of one file never compare and write at the same time.
const queues = new Map()
export async function oneAtATime(key, run) {
  const turn = (queues.get(key) ?? Promise.resolve()).then(run)
  const settled = turn.catch(() => {})
  queues.set(key, settled)
  try { return await turn } finally { if (queues.get(key) === settled) queues.delete(key) }
}

const conflict = diskConflict => ({ ok: false, diskConflict })
function preconditionOf(value) {
  const { expectedSignature, allowMissing, requireLosslessUtf8, createMode } = value ?? {}
  if (typeof expectedSignature !== 'string' || !expectedSignature || expectedSignature.length > 64) throw invalid('Missing disk precondition')
  if (createMode !== undefined && !(Number.isInteger(createMode) && createMode >= 0 && createMode <= 0o777)) throw invalid('Invalid createMode')
  const length = /^[0-9a-f]{1,8}-[0-9a-f]{1,8}-([0-9a-f]{1,13})$/.exec(expectedSignature)
  return { expectedSignature, length: length ? parseInt(length[1], 16) : -1,
    allowMissing: allowMissing === true, lossless: requireLosslessUtf8 === true, createMode }
}
function contentOf(p) {
  // Anything but text would empty the file.
  if (typeof p?.content !== 'string') throw invalid('Missing file content')
  return Buffer.from(p.content, 'utf8')
}

/** Saves whatever is there now. */
export async function writeFile(root, p) {
  return writeBytes(root, p, contentOf(p))
}

export async function writeBytes(root, p, bytes) {
  const relative = writablePath(p.relativePath)
  const { real } = await target(root, relative)
  return oneAtATime(real, async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await target(root, relative)
      if (current.real === real && await replace(real, current.info, bytes, relative)) return { ok: true }
    }
    throw new RpcError('file_write_refused', `${relative} keeps being changed by another program, so it was not saved.`)
  })
}

/** Saves only over the text the page last read; otherwise it answers why not and leaves the file alone. */
export async function writeIfUnchanged(root, p) {
  return writeBytesIfUnchanged(root, p, contentOf(p))
}

export async function writeBytesIfUnchanged(root, p, bytes) {
  const relative = writablePath(p.relativePath), expected = preconditionOf(p.diskPrecondition)
  const { real } = await target(root, relative)
  return oneAtATime(real, async () => {
    const current = await target(root, relative), { info } = current
    if (current.real !== real) return conflict('changed')
    if (!info) {
      if (!expected.allowMissing) return conflict('missing')
      return await replace(real, null, bytes, relative, expected.createMode) ? { ok: true } : conflict('changed')
    }
    // A UTF-16 unit takes one to three bytes, so a longer file cannot be the one that was read.
    const most = Math.max(expected.length * 3, bytes.length)
    if (info.size > most) return conflict('changed')
    const found = await readRegular(real, most + 1, relative)
    if (found.bytes.length > most) return conflict('changed')
    if (found.bytes.equals(bytes)) return { ok: true, unchanged: true }
    if (textSignature(found.bytes.toString('utf8')) !== expected.expectedSignature) return conflict('changed')
    // Saving would turn bytes that are not text into replacement characters.
    if (expected.lossless && (!isUtf8(found.bytes) || looksBinary(found.bytes))) return conflict('not-utf8')
    return await replace(real, info, bytes, relative) ? { ok: true } : conflict('changed')
  })
}

/** Replaces bytes only over the binary file the page last read, unless Overwrite was selected. */
export async function replaceBytes(root, p, bytes) {
  const relative = writablePath(p.finalRelativePath), expected = p.bytesPrecondition
  if (!expected || typeof expected !== 'object' || Array.isArray(expected) ||
      (expected.expectedSha256 !== undefined && (typeof expected.expectedSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(expected.expectedSha256))) ||
      (expected.allowMissing !== undefined && typeof expected.allowMissing !== 'boolean')) throw invalid('Invalid bytes precondition')
  if (expected.expectedSha256 === undefined) return writeBytes(root, { relativePath: relative }, bytes)
  const { real } = await target(root, relative)
  return oneAtATime(real, async () => {
    const current = await target(root, relative), { info } = current
    if (current.real !== real) return conflict('changed')
    if (!info && !expected.allowMissing) return conflict('missing')
    if (info) {
      let handle
      try {
        handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        if (!same(info, await handle.stat())) return conflict('changed')
        const hash = createHash('sha256')
        for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk)
        if (hash.digest('hex') !== expected.expectedSha256) return conflict('changed')
      } catch (error) {
        if (isMissing(error) || error.code === 'ELOOP') return conflict('changed')
        throw new RpcError('path_unavailable', `${relative} cannot be read.`)
      } finally { await handle?.close() }
    }
    return await replace(real, info, bytes, relative) ? { ok: true } : conflict('changed')
  })
}

/** The folder a new entry goes into, made where it is missing; every step stays inside the worktree. */
export async function parentFolder(root, relative) {
  let folder = await outsideGit(root, await confine(root, ''))
  const parts = relative.split('/').slice(0, -1)
  for (let at = 1; at <= parts.length; at++) {
    const step = parts.slice(0, at).join('/')
    folder = await confine(root, step).catch(async error => {
      // A link that leads nowhere is "missing" too; mkdir then fails on its name.
      if (error.code !== 'path_not_found') throw error
      await mkdir(path.join(folder, parts[at - 1]))
      return confine(root, step)
    })
    await outsideGit(root, folder)
  }
  return folder
}
async function create(root, value, make) {
  const relative = writablePath(value)
  try {
    await make(path.join(await parentFolder(root, relative), path.basename(relative)))
    return { ok: true }
  } catch (error) {
    if (error instanceof RpcError) throw error
    if (error.code === 'EEXIST') throw taken(relative)
    if (error.code === 'ENOTDIR') throw new RpcError('not_a_directory', `${path.dirname(relative)} is not a folder.`)
    if (isMissing(error)) throw notFound(relative)
    if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw denied(relative)
    throw new RpcError('path_unavailable', `${relative} could not be created (${error.code ?? 'unknown'}).`)
  }
}
// The page's Undo of a new notebook compares the file with exactly this text (new-ipynb-content.ts).
const NOTEBOOK = JSON.stringify({ cells: [{ cell_type: 'code', id: 'cell-1', metadata: {}, execution_count: null,
  outputs: [], source: [] }], metadata: {}, nbformat: 4, nbformat_minor: 5 }, null, 1) + '\n'
export const createFile = (root, value) => create(root, value, async file => {
  const handle = await open(file, 'wx')
  try { if (/\.ipynb$/i.test(file)) await handle.writeFile(NOTEBOOK) } finally { await handle.close() }
})
export const createFolder = (root, value) => create(root, value, folder => mkdir(folder))
