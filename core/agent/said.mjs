// Text projection and folded cache adapted from Alma (MIT); see LICENSE-alma.
import { constants } from 'node:fs'
import * as fs from 'node:fs/promises'
import { askOf, grew } from './earlier.mjs'

const slice = 64 * 1024, maxLine = 8 * 1024 * 1024
const same = (a, b) => a && b && a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
  a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs
export const fold = text => text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/ς/g, 'σ').replace(/ß/g, 'ss')
const lineText = text => text.replace(/\s+/gu, ' ').trim()
const timestamp = text => typeof text === 'string' && Number.isFinite(Date.parse(text)) ? new Date(text).toISOString() : null
// The cheap negative test is anchored at the top-level first key. Unknown layouts use the JSON parser.
const nonSpeech = /^\s*\{\s*"type"\s*:\s*"(?:api-request(?:-blob)?|data-flow-records|last-prompt|mode|session-owner|file-history-snapshot|queue-operation|cost-state|ai-title|custom-title|summary)"/
function row(bytes, entry, id, reserve) {
  const head = bytes.subarray(0, 100).toString('utf8')
  if (nonSpeech.test(head) && !bytes.includes('\\u') && !bytes.includes('"entrypoint"') && !bytes.includes('"isSidechain"') && !bytes.includes('"sessionId"')) return
  const text = bytes.toString('utf8')
  // Normal bookkeeping rows carry the same session id. Only skip when the envelope is unambiguous.
  if (nonSpeech.test(head) && !/"(?:entrypoint|isSidechain)"\s*:/.test(text) &&
      !text.includes('\\u') && (!text.includes('"sessionId"') ||
        text.indexOf('"sessionId"') === text.lastIndexOf('"sessionId"') && text.includes('"sessionId":"'+id+'"'))) return
  let o
  try { o = JSON.parse(text) } catch { if (text.trim()) entry.partial = true; return }
  if (!o || typeof o !== 'object') return
  if (o.isSidechain || /^sdk(?:-|$)/i.test(o.entrypoint ?? '') ||
      o.sessionId != null && String(o.sessionId).toLowerCase() !== id.toLowerCase()) { entry.excluded = true; return }
  let value, key
  if (o.type === 'user' || o.type === 'attachment') {
    const ask = askOf(o, true)
    if (!ask) return
    value = ask.text
    if (ask.uuid) key = 'u:' + ask.uuid
    if (key && entry.messages.has(key)) return
  } else if (o.type === 'assistant' && !o.isMeta) {
    const content = o.message?.content
    value = typeof content === 'string' ? lineText(content) : Array.isArray(content)
      ? lineText(content.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join(' ')) : ''
    if (o.message?.id) key = 'a:' + o.message.id
  }
  if (!value) return
  key ??= entry.sequence++
  const part = { text: value, folded: fold(value) }, prev = entry.messages.get(key)
  if (!reserve(160 + 2 * (value.length + part.folded.length + (prev ? 0 : String(key).length)))) {
    entry.partial = true
    return
  }
  if (prev) prev.parts.push(part)
  else entry.messages.set(key, { role:o.type === 'assistant' ? 'assistant' : 'user', timestamp:timestamp(o.timestamp), parts:[part] })
}

// The map is ordered least recently used first. Charge UTF-16 worst-case storage for text
// and keys plus an allowance per block; buffers live only until one bounded line has been read.
export function textCache({ budget = 32 * 1024 * 1024, io = fs } = {}) {
  const entries = new Map()
  let bytes = 0, bytesRead = 0
  function forget(path) {
    const e = entries.get(path)
    if (e) { bytes -= e.cost; entries.delete(path) }
  }
  function keep(paths) { for (const path of entries.keys()) if (!paths.has(path)) forget(path) }
  async function read(source, stop = () => {}) {
    const { row: { filePath:path, sessionId:id }, stat:expected } = source
    stop()
    const st = await io.lstat(path)
    if (!st.isFile() || !grew(expected, st) || await io.realpath(path) !== path) throw Error('Source changed')
    const known = entries.get(path)
    if (known && same(known.stat, st)) { entries.delete(path); entries.set(path, known); return known }
    let append = known && known.stat.dev === st.dev && known.stat.ino === st.ino && st.size > known.stat.size
    forget(path)
    const fd = await io.open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!grew(st, await fd.stat())) throw Error('Source changed')
      if (append && known.unterminated) {
        const first = Buffer.alloc(1)
        const {bytesRead:n} = await fd.read(first, 0, 1, known.end)
        append = n === 1 && first[0] === 10
      }
      const e = append ? known : { messages:new Map(), sequence:0, end:0, cost:256 + 2 * path.length, excluded:false, partial:false }
      const reserve = n => {
        while (bytes + e.cost + n > budget && entries.size) forget(entries.keys().next().value)
        if (e.cost + n > budget) return false
        e.cost += n
        return true
      }
      const buf = Buffer.allocUnsafe(slice)
      const tail = e.tail
      if (tail) { e.cost -= tail.length + 64; e.tail = null }
      let pos = e.end + (tail?.length ?? 0), parts = tail ? [tail] : [], length = tail?.length ?? 0,
        overflow = false, retain = true
      while (pos < st.size && !e.excluded) {
        stop()
        const {bytesRead:n} = await fd.read(buf, 0, Math.min(slice, st.size - pos), pos)
        if (!n) throw Error('Short read')
        bytesRead += n
        for (let i = 0; i < n;) {
          const j = buf.subarray(0,n).indexOf(10, i), end = j < 0 ? n : j
          length += end - i
          if (length > maxLine) { overflow = true; parts = [] }
          if (!overflow) parts.push(Buffer.from(buf.subarray(i,end)))
          if (j < 0) break
          if (overflow) { e.partial = true; e.excluded = true; break }
          row(parts.length === 1 ? parts[0] : Buffer.concat(parts, length), e, id, reserve)
          i = j + 1; e.end = pos + i; length = 0; parts = []
          if (e.excluded) break
        }
        pos += n
      }
      e.unterminated = false
      if (length && !overflow && !e.excluded) {
        const last = Buffer.concat(parts, length)
        // A complete object need not have its final newline yet. A partial object must be
        // reread from its byte boundary on append, not decoded one half-character at a time.
        let complete = false
        try { JSON.parse(last.toString('utf8')); complete = true } catch {}
        if (complete) { row(last,e,id,reserve); e.end = st.size; e.unterminated = true }
        else if (reserve(last.length + 64)) e.tail = last
        else retain = false
      }
      if (!grew(st, await fd.stat()) || !grew(st, await io.lstat(path)) || await io.realpath(path) !== path) throw Error('Source changed')
      stop()
      e.pending = !e.excluded && e.end !== st.size
      e.stat = st
      if (retain && !overflow && reserve(0)) { entries.set(path, e); bytes += e.cost }
      return e
    } finally { await fd.close() }
  }
  return { read, keep, stats: () => ({ bytes, bytesRead, files:entries.size }) }
}
