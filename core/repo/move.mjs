// Renaming, moving, duplicating and deleting in the file tree. A name that is taken stays as it is,
// a link is moved and deleted itself and never followed, and what is deleted goes to the Trash.
import { constants } from 'node:fs'
import { cp, link, lstat, rename, rm, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { confine, isInside, isMissing, notFound } from './paths.mjs'
import { notTrashed } from './trash.mjs'
import { SAVE_PREFIX, denied, oneAtATime, outsideGit, parentFolder, taken, writablePath } from './write.mjs'

const peek = file => lstat(file).catch(error => { if (isMissing(error)) return null; throw error })

/** The entry a path names, the link itself where it is one: { real, info }. */
async function entryAt(root, relative) {
  const above = path.dirname(relative)
  const parent = await outsideGit(root, await confine(root, above === '.' ? '' : above))
  const real = path.join(parent, path.basename(relative)), info = await peek(real)
  if (!info) throw notFound(relative)
  return { real, info }
}

const fold = name => name.normalize('NFC').toLowerCase()
/** Whether `to` is only another spelling of `from`, on a disk that takes upper and lower case for the same. */
const respelled = (from, to) => path.dirname(from) === path.dirname(to) && fold(path.basename(from)) === fold(path.basename(to))

/** Gives `from` the name `to`, which must be free. */
async function place(from, info, to, relative) {
  const there = await peek(to)
  if (there && !(there.ino === info.ino && there.dev === info.dev && respelled(from, to))) throw taken(relative)
  if (!there && info.isFile()) {
    // Unlike a rename, a link fails when the name was taken in the meantime.
    try { await link(from, to) } catch (error) {
      if (error.code === 'EEXIST') throw taken(relative)
      if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EMLINK'].includes(error.code)) throw error
      return rename(from, to)
    }
    try { return await unlink(from) } catch (error) {
      await unlink(to).catch(() => {})
      throw error
    }
  }
  await rename(from, to)
}

function failure(error, relative, done) {
  if (error instanceof RpcError) return error
  if (error.code === 'ENOTDIR') return new RpcError('not_a_directory', `${path.dirname(relative)} is not a folder.`)
  if (isMissing(error)) return notFound(relative)
  if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) return taken(relative)
  if (['EACCES', 'EPERM', 'EROFS'].includes(error.code)) return denied(relative)
  if (['ENOSPC', 'EDQUOT'].includes(error.code)) return new RpcError('disk_full', `The disk is full; ${relative} was not ${done}.`)
  return new RpcError('path_unavailable', `${relative} could not be ${done} (${error.code ?? 'unknown'}).`)
}
const intoItself = (from, to, info) => {
  if (info.isDirectory() && to !== from && isInside(from, to)) {
    throw new RpcError('invalid_argument', 'A folder cannot be put inside itself.')
  }
}

export async function renamePath(root, p) {
  const from = writablePath(p.oldRelativePath), to = writablePath(p.newRelativePath)
  return oneAtATime('move ' + root, async () => {
    try {
      const { real, info } = await entryAt(root, from)
      intoItself(from, to, info)
      if (from !== to) await place(real, info, path.join(await parentFolder(root, to), path.basename(to)), to)
      return { ok: true }
    } catch (error) { throw failure(error, error.path && isMissing(error) ? from : to, 'moved') }
  })
}

/** The copy is made under a name of our own and takes its real one when it is complete. */
export async function copyPath(root, p) {
  const from = writablePath(p.sourceRelativePath), to = writablePath(p.destinationRelativePath)
  let draft
  try {
    const { real, info } = await entryAt(root, from)
    intoItself(from, to, info)
    const folder = await parentFolder(root, to), target = path.join(folder, path.basename(to))
    if (await peek(target)) throw taken(to)
    draft = path.join(folder, SAVE_PREFIX + randomUUID())
    await cp(real, draft, { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
    await place(draft, await lstat(draft), target, to)
    return { ok: true }
  } catch (error) {
    throw failure(error, to, 'copied')
  } finally { if (draft) await rm(draft, { recursive: true, force: true }).catch(() => {}) }
}

/** `recursive` says that the page knows it is deleting a folder with all that is in it. */
export async function deletePath(root, p, trash) {
  const relative = writablePath(p.relativePath)
  return oneAtATime('move ' + root, async () => {
    const { real, info } = await entryAt(root, relative).catch(error => { throw failure(error, relative, 'deleted') })
    if (info.isDirectory() && p.recursive !== true) throw new RpcError('is_a_directory', `${relative} is a folder.`)
    const [left] = await trash([real])
    if (left) throw notTrashed(relative, left.reason)
    return { ok: true }
  })
}
