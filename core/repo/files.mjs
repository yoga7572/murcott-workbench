// The file tree and the text of a file. Reads only, and only below the worktree it was asked about.
import { constants } from 'node:fs'
import { lstat, open, readdir, readlink, stat } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { gitReason } from './git.mjs'
import { confine, isInside, isMissing, notFound, outside, relativePath } from './paths.mjs'

// Past this the text is cut and marked `truncated`; the page then asks for the file in pieces.
export const READ_LIMIT = 512 * 1024
export const CHUNK_LIMIT = 512 * 1024
// What the page is prepared to take in one answer.
export const ANSWER_LIMIT = 4 * 1024 * 1024 - 4096
// The kinds the page can show from their bytes.
export const PREVIEWS = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.pdf': 'application/pdf' }
const BINARY = new Set(['.avif', '.bmp', '.gif', '.heic', '.ico', '.jpeg', '.jpg', '.mov', '.mp3', '.mp4', '.pdf', '.png', '.webp', '.zip'])
const collator = new Intl.Collator('en', { numeric: true })

/** '.ext' in lower case; a bare dotfile has none. */
export function extension(file) {
  const name = path.basename(file), dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}
export const isBinaryName = file => BINARY.has(extension(file))
// Git's own test: a zero byte near the start.
export const looksBinary = bytes => bytes.subarray(0, 8192).includes(0)

export function sortEntries(entries) {
  return entries.sort((a, b) => b.isDirectory - a.isDirectory || collator.compare(a.name, b.name) || (a.name < b.name ? -1 : 1))
}

export async function readDirectory(root, value, { followSymlinks = false } = {}) {
  const relative = relativePath(value, { root: true }), dir = await confine(root, relative)
  let found
  try { found = await readdir(dir, { withFileTypes: true }) }
  catch (error) {
    throw error.code === 'ENOTDIR' ? new RpcError('not_a_directory', `${relative} is not a folder.`)
      : new RpcError('path_unavailable', `${relative || 'This workspace'} cannot be opened.`)
  }
  const entries = []
  for (const entry of found) {
    const isSymlink = entry.isSymbolicLink()
    let isDirectory = !isSymlink && entry.isDirectory()
    if (isSymlink && followSymlinks) {
      // A link that is broken or leads out of the worktree stays a file that cannot be opened.
      isDirectory = await confine(root, path.join(relative, entry.name)).then(stat).then(info => info.isDirectory(), () => false)
    }
    entries.push({ name: entry.name, isDirectory, isSymlink })
  }
  return sortEntries(entries)
}

/** Up to `limit` bytes of a regular file from `offset`, how large it is and its times. `real` is a path without links. */
export async function readRegular(real, limit, label, offset = 0) {
  let handle
  try {
    // Without waiting on a pipe, and without following a link put there since the path was checked.
    handle = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const { size, mtimeMs, ctimeMs } = await handle.stat().then(info => { if (!info.isFile()) throw new RpcError('not_a_file', `${label} is not a file.`); return info })
    const bytes = Buffer.alloc(Math.min(Math.max(0, size - offset), limit))
    let filled = 0
    while (filled < bytes.length) {
      const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, offset + filled)
      if (!bytesRead) break
      filled += bytesRead
    }
    return { bytes: bytes.subarray(0, filled), size, mtimeMs, ctimeMs }
  } catch (error) {
    throw error instanceof RpcError ? error : new RpcError('path_unavailable', `${label} cannot be read.`)
  } finally { await handle?.close() }
}

export async function readText(root, value) {
  const relative = relativePath(value), real = await confine(root, relative)
  // The page looks for exactly this message to show the file as a picture or as "binary" instead.
  const binary = () => new RpcError('binary_file', 'binary_file')
  if (isBinaryName(relative)) throw binary()
  const { bytes } = await readRegular(real, READ_LIMIT + 1, relative)
  if (looksBinary(bytes)) throw binary()
  const truncated = bytes.length > READ_LIMIT
  // `stream` leaves out a character the cut went through.
  const content = truncated
    ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes.subarray(0, READ_LIMIT), { stream: true }) : bytes.toString('utf8')
  return { relativePath: relative, content, truncated, byteLength: bytes.length }
}

export async function statFile(root, value) {
  const relative = relativePath(value, { root: true }), real = await confine(root, relative)
  const info = await stat(real).catch(error => {
    throw isMissing(error) ? notFound(relative) : new RpcError('path_unavailable', `${relative || 'This workspace'} cannot be read.`)
  })
  return { size: info.size, isDirectory: info.isDirectory(), mtime: info.mtimeMs, mode: info.mode & 0o777, ctime: info.ctimeMs }
}

// Even a dangling link (or a missing child behind it) must not disclose an outside path.
async function checkMissingPath(top, relative) {
  const parentPath = path.posix.dirname(relative)
  let parent
  try { parent = await confine(top, parentPath === '.' ? '' : parentPath) }
  catch (error) {
    if (error.code !== 'path_not_found') throw error
    return checkMissingPath(top, parentPath)
  }
  let link
  try { link = await readlink(path.join(parent, path.basename(relative))) }
  catch (error) {
    if (isMissing(error) || error.code === 'EINVAL') return
    throw new RpcError('path_unavailable', `${relative} cannot be read.`)
  }
  const destination = path.resolve(parent, link)
  if (!isInside(top, destination)) throw outside()
  // Follow the missing destination's own parents, which may themselves be links.
  const next = path.relative(top, destination)
  try { await confine(top, next) }
  catch (error) {
    if (error.code !== 'path_not_found') throw error
    await checkMissingPath(top, next)
  }
}

export async function pathsExist(root, paths) {
  if (!Array.isArray(paths) || paths.length > 128 || paths.some(value => typeof value !== 'string')) {
    throw new RpcError('invalid_argument', 'Invalid path existence batch')
  }
  return Promise.all(paths.map(async value => {
    try {
      try { await statFile(root, value); return { exists: true } }
      catch (error) {
        if (error.code !== 'path_not_found') throw error
        await checkMissingPath(await confine(root, ''), relativePath(value, { root: true }))
        return { exists: false }
      }
    } catch (error) { return { error: error.message } }
  }))
}

/** One piece of a file. The page puts the pieces together and compares size and times before and after. */
export async function readChunk(root, value, offset, length) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > CHUNK_LIMIT) {
    throw new RpcError('invalid_argument', 'Invalid file range')
  }
  const relative = relativePath(value)
  const { bytes, size, mtimeMs, ctimeMs } = await readRegular(await confine(root, relative), length, relative, offset)
  return { contentBase64: bytes.toString('base64'), bytesRead: bytes.length, eof: offset + bytes.length >= size,
    size, mtime: mtimeMs, ctime: ctimeMs }
}

/** A whole file to show: a picture or PDF as base64, text as text, anything else only as "binary". */
export async function readPreview(root, value) {
  const relative = relativePath(value), real = await confine(root, relative), mimeType = PREVIEWS[extension(relative)]
  // Exactly this message makes the page ask for the file in pieces.
  const tooLarge = () => new RpcError('file_too_large', 'file_too_large')
  const picture = content => ({ content, isBinary: true, isImage: true, mimeType })
  const limit = mimeType ? Math.floor((ANSWER_LIMIT - JSON.stringify(picture('')).length) / 4) * 3 : READ_LIMIT
  const { bytes, size } = await readRegular(real, limit, relative)
  if (size > limit) throw tooLarge()
  if (mimeType) return picture(bytes.toString('base64'))
  if (looksBinary(bytes)) return { content: '', isBinary: true }
  const answer = { content: bytes.toString('utf8'), isBinary: false }
  // Control characters take up to six times their size on the way.
  if (Buffer.byteLength(JSON.stringify(answer)) > ANSWER_LIMIT) throw tooLarge()
  return answer
}

// Git refuses a whole question when one path lies behind a link or inside a submodule.
async function answerable(root, paths) {
  const known = new Map()
  const crossable = dir => {
    if (dir === '.') return true
    if (!known.has(dir)) {
      known.set(dir, (async () => await crossable(path.dirname(dir)) &&
        await lstat(path.join(root, dir)).then(info => !info.isSymbolicLink(), () => true) &&
        await lstat(path.join(root, dir, '.git')).then(() => false, () => true))())
    }
    return known.get(dir)
  }
  const keep = await Promise.all(paths.map(file => crossable(path.dirname(file))))
  return paths.filter((_, at) => keep[at])
}

/** Which of `values` git ignores, spelled as they were sent. */
export async function ignoredPaths(git, root, values, { signal } = {}) {
  if (!Array.isArray(values) || values.length > 2000) throw new RpcError('invalid_argument', 'Invalid paths')
  for (const value of values) relativePath(value)
  const ask = async paths => {
    if (!paths.length) return { code: 1, stdout: '' }
    return git(root, ['check-ignore', '-z', '--stdin'], { signal, input: paths.join('\0') + '\0' })
  }
  let answer = await ask(values)
  if (answer.code > 1) answer = await ask(await answerable(root, values))
  if (answer.code > 1) throw new RpcError('git_failed', gitReason(answer))
  return answer.stdout.split('\0').filter(Boolean)
}
