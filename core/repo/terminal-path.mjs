// The caller is the authenticated local window; a phone, remote host or other principal needs a new authorization boundary.
import { constants } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { RpcError } from '../rpc/host.mjs'
import { ANSWER_LIMIT, CHUNK_LIMIT, PREVIEWS, READ_LIMIT, extension, isBinaryName, looksBinary } from './files.mjs'
import { isInside, isMissing } from './paths.mjs'

export const TERMINAL_PATH_CAPABILITIES = ['files.resolve-terminal-path.cross-workspace.v1',
  'files.resolve-terminal-path.absolute-files.v1', 'files.readTerminalArtifactChunk.v1']
const absolute = text => typeof text === 'string' && path.isAbsolute(text) && !text.includes('\0')

function location(value, cwd, home) {
  if (typeof value !== 'string' || !value || value.includes('\0')) return null
  if (/^file:/i.test(value)) {
    try {
      if (!/^file:\/\//i.test(value)) return null
      const url = new URL(value)
      if (url.search || url.hash || url.username || url.password || url.port ||
          !['', 'localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null
      url.hostname = ''
      return fileURLToPath(url)
    } catch { return null }
  }
  if (value.startsWith('//') || /^[a-z][a-z\d+.\-]*:\/\//i.test(value)) return null
  // Keep ".." for realpath: normalizing it first would select a different file after a symlink.
  return value.startsWith('~/') ? home + '/' + value.slice(2) : absolute(value) ? value : cwd + '/' + value
}

export const terminalForeground = (book, backend) => async (key, owner) => {
  const pane = book.lookup(key)
  return pane.worktree === owner ? (await backend.inspect(pane.handle))?.foreground?.cwd : null
}

export async function resolveTerminalPath(place, p, { home, foreground, workspaces, grants }) {
  const empty = { worktree: place.id, relativePath: null, absolutePath: null, exists: false, isDirectory: false }
  const live = p.terminal ? await foreground(p.terminal, place.id) : null
  const candidate = location(p.pathText, absolute(live) ? live : absolute(p.cwd) ? p.cwd : place.root, home)
  if (!candidate) return empty
  const owners = [place, ...(p.crossWorkspace === true ? await workspaces() : [])]
  const roots = []
  for (const owner of owners) {
    const real = await realpath(owner.root).catch(() => null)
    if (real) roots.push({ owner, real })
  }
  if (!grants) {
    const lexical = path.resolve(candidate)
    if (!roots.some(({ owner, real }) => isInside(owner.root, lexical) || isInside(real, lexical))) return empty
  }
  let target
  try { target = await realpath(candidate) } catch (e) {
    if (isMissing(e) || !grants) return empty
    throw new RpcError('path_unavailable', 'Cannot resolve this path.')
  }
  let chosen = null, top = ''
  for (const { owner, real } of roots) {
    if (real.length > top.length && isInside(real, target)) { chosen = owner; top = real }
  }
  if (!chosen && !grants) return empty
  const info = await stat(target).catch(e => { if (isMissing(e)) return null; throw e })
  if (!info) return empty
  if (!info.isDirectory() && !info.isFile()) throw new RpcError('not_a_file', 'This is not a regular file or directory.')
  if (!chosen) {
    const outside = { ...empty, absolutePath: target, exists: true, isDirectory: info.isDirectory() }
    if (info.isDirectory() || p.existenceOnly === true) return outside
    return { ...outside, openTarget: await grants.issue(place.id, target) }
  }
  const relativePath = path.relative(top, target)
  return { worktree: chosen.id, relativePath, absolutePath: target, exists: true, isDirectory: info.isDirectory(),
    ...(!info.isDirectory() && !p.existenceOnly ? { openTarget: { kind: 'worktree-file', provider: 'local', relativePath, absolutePath: target } } : {}) }
}

const TTL = 10 * 60_000, MAX_GRANTS = 128, MAX_FILE = 8 * 1024 * 1024
const fail = code => { throw new RpcError(code, code) }
const stale = () => fail('terminal_file_grant_stale')
const stamp = s => [s.dev, s.ino, s.birthtimeNs, s.nlink, s.size, s.mtimeNs, s.ctimeNs].join(':')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

// One bounded snapshot from a verified descriptor. Check the pathname again before exposing any bytes.
async function snapshot(target, expected) {
  let handle
  try {
    if (await realpath(target) !== target) stale()
    const at = await lstat(target, { bigint: true })
    if (!at.isFile()) return expected ? stale() : fail('not_a_file')
    const signature = stamp(at)
    if (expected && expected.signature !== signature) stale()
    if (at.size > BigInt(MAX_FILE)) fail('file_too_large')
    handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const same = async () => {
      const seen = await handle.stat({ bigint: true })
      if (!seen.isFile() || stamp(seen) !== signature) stale()
    }
    await same()
    const size = Number(at.size), bytes = Buffer.alloc(size + 1)
    let used = 0
    while (used < bytes.length) {
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used !== size) stale()
    const content = bytes.subarray(0, used), digest = hash(content)
    if (expected && expected.digest !== digest) stale()
    await same()
    if (await realpath(target) !== target || stamp(await lstat(target, { bigint: true })) !== signature) stale()
    return { signature, digest, content, size, mtime: Number(at.mtimeNs) / 1e6, ctime: Number(at.ctimeNs) / 1e6 }
  } catch (error) {
    if (error instanceof RpcError) throw error
    if (expected) stale()
    throw new RpcError('path_unavailable', 'This file cannot be opened.')
  } finally { await handle?.close() }
}

// Private to this host instance. Neither selector strings nor a claimed client identity are authority.
export function terminalGrants(clock = Date.now) {
  const live = new Map()
  let reading = 0
  const readSnapshot = async (...args) => {
    if (reading >= 4) fail('terminal_file_busy')
    reading++
    try { return await snapshot(...args) } finally { reading-- }
  }
  const dropExpired = () => { const now = clock(); for (const [id, g] of live) if (now >= g.until) live.delete(id) }
  const requireGrant = (place, p) => {
    dropExpired()
    const grant = live.get(p.grantId)
    if (!grant) fail('terminal_file_grant_expired')
    if (grant.owner !== place.id || grant.path !== p.absolutePath) fail('terminal_file_grant_mismatch')
    return grant
  }
  return {
    clear: () => live.clear(),
    async issue(owner, target) {
      const { content, size, signature, digest } = await readSnapshot(target)
      dropExpired()
      if (live.size >= MAX_GRANTS) live.delete(live.keys().next().value)
      const id = randomUUID()
      live.set(id, { owner, path: target, signature, digest, until: clock() + TTL })
      return { kind: 'absolute-file', provider: 'local', absolutePath: target, grantId: id,
        readOnly: true, byteLength: size, ...(looksBinary(content) || isBinaryName(target) ? { binary: true } : {}) }
    },
    async read(kind, place, p) {
      const grant = requireGrant(place, p)
      const { size, mtime, ctime, content } = await readSnapshot(grant.path, grant)
      requireGrant(place, p)
      const meta = { size, mtime, ctime }
      if (kind === 'stat') return { ...meta, isDirectory: false }
      if (kind === 'chunk') {
        const { offset, length } = p
        if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1 || length > CHUNK_LIMIT) fail('invalid_file_range')
        const bytes = content.subarray(offset, Math.min(size, offset + length))
        return { ...meta, contentBase64: bytes.toString('base64'), bytesRead: bytes.length, eof: offset + bytes.length >= size }
      }
      if (kind === 'preview') {
        const mimeType = PREVIEWS[extension(grant.path)]
        const budget = p.maxContentBytes ?? ANSWER_LIMIT
        if (!Number.isSafeInteger(budget) || budget <= 0) fail('invalid_argument')
        if (size > (mimeType ? ANSWER_LIMIT * 3 / 4 : READ_LIMIT)) fail('file_too_large')
        const result = mimeType ? { content: content.toString('base64'), isBinary: true, isImage: mimeType.startsWith('image/'), mimeType }
          : looksBinary(content) ? { content: '', isBinary: true } : { content: content.toString('utf8'), isBinary: false }
        if (Buffer.byteLength(JSON.stringify(result)) > Math.min(budget, ANSWER_LIMIT)) fail('file_too_large')
        return result
      }
      if (isBinaryName(grant.path) || looksBinary(content)) fail('binary_file')
      if (size > READ_LIMIT) fail('file_too_large')
      return { worktree: place.id, relativePath: grant.path, content: content.toString('utf8'), truncated: false, byteLength: size }
    }
  }
}
