// Pending text saves and binary uploads share one bounded, in-memory staging area.
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { SAVE_PREFIX, writablePath, target, writeBytes, writeBytesIfUnchanged, replaceBytes } from './write.mjs'

const fail = (code, message) => { throw new RpcError(code, message) }
const invalid = message => fail('invalid_argument', message)
const unknown = () => fail('staged_save_unknown', 'This save is no longer available.')
const limit = () => fail('staged_save_limit', 'The limit for pending file saves was reached.')
const ok = { ok: true }
function bytesOf(value) {
  if (typeof value !== 'string' || value.length % 4 === 1 ||
      (value.includes('=') && value.length % 4 !== 0) || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) {
    invalid('File content must be base64.')
  }
  return Buffer.from(value, 'base64')
}
function saveId(p) {
  if (typeof p?.saveId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(p.saveId)) invalid('Invalid save id.')
  return p.saveId
}
function tempPath(value) {
  const relative = writablePath(value)
  if (!path.basename(relative).startsWith(SAVE_PREFIX)) invalid('Invalid temporary file name.')
  return relative
}

export function createStaged({ maxBytesPerSave = 50 * 1024 * 1024, maxSavesPerHost = 8, idleMs = 120_000 } = {}, findPlace) {
  const pending = new Map()
  let closed = false
  function remove(key) {
    const row = pending.get(key)
    if (row) { clearTimeout(row.timer); pending.delete(key) }
    return row
  }
  function touch(key, row) {
    clearTimeout(row.timer)
    row.timer = setTimeout(() => remove(key), idleMs)
    row.timer.unref()
  }
  function start(key, row) {
    if (closed || pending.size >= maxSavesPerHost || pending.has(key)) limit()
    pending.set(key, row)
    touch(key, row)
  }
  function get(key) { return pending.get(key) ?? unknown() }
  function take(key) { const row = get(key); remove(key); return row }
  function append(key, row, bytes) {
    if (row.size + bytes.length > maxBytesPerSave) limit()
    if (row.total !== undefined && row.size + bytes.length > row.total) {
      fail('staged_save_out_of_order', 'The chunk exceeds the declared file size.')
    }
    if (bytes.length) row.chunks.push(bytes)
    row.size += bytes.length
    touch(key, row)
    return ok
  }
  const uploadKey = (id, relative) => JSON.stringify([id, relative])
  return {
    async begin(root, p, id) {
      const relative = writablePath(p.relativePath)
      if (!Number.isSafeInteger(p.totalBytes) || p.totalBytes < 0) invalid('Invalid file size.')
      if (p.totalBytes > maxBytesPerSave) limit()
      await target(root, relative)
      const key = randomUUID()
      start(key, { id, relative, total: p.totalBytes, size: 0, chunks: [] })
      return { saveId: key }
    },
    chunk(p) {
      const key = saveId(p), row = get(key)
      if (!Number.isSafeInteger(p.offset) || p.offset < 0) invalid('Invalid chunk offset.')
      if (p.offset !== row.size) fail('staged_save_out_of_order', 'The chunk is not at the next offset.')
      return append(key, row, bytesOf(p.contentBase64))
    },
    async commit(p, ctx) {
      const row = take(saveId(p))
      if (row.size !== row.total) fail('staged_save_incomplete', 'The file save is missing some bytes.')
      const condition = p.diskPrecondition
      if (condition !== undefined && (!condition || typeof condition !== 'object' || Array.isArray(condition) ||
          ['allowMissing', 'requireLosslessUtf8'].some(key => condition[key] !== undefined && typeof condition[key] !== 'boolean'))) {
        invalid('Invalid disk precondition.')
      }
      const { root } = await findPlace(row.id, ctx)
      const bytes = Buffer.concat(row.chunks, row.size), params = { relativePath: row.relative, diskPrecondition: p.diskPrecondition }
      return p.diskPrecondition === undefined ? writeBytes(root, params, bytes) : writeBytesIfUnchanged(root, params, bytes)
    },
    abort(p) { remove(saveId(p)); return ok },
    async upload(root, p, id) {
      const relative = tempPath(p.relativePath), key = uploadKey(id, relative), bytes = bytesOf(p.contentBase64)
      if (p.append !== undefined && typeof p.append !== 'boolean') invalid('Invalid append flag.')
      await target(root, relative)
      if (p.append === true) return append(key, get(key), bytes)
      if (bytes.length > maxBytesPerSave) limit()
      const row = { size: 0, chunks: [] }
      start(key, row)
      return append(key, row, bytes)
    },
    async replace(root, p, id) {
      const relative = tempPath(p.tempRelativePath), row = take(uploadKey(id, relative))
      await target(root, relative)
      return replaceBytes(root, p, Buffer.concat(row.chunks, row.size))
    },
    close() { closed = true; for (const key of pending.keys()) remove(key) }
  }
}
