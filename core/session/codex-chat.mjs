// A read-only view of an authorized, paginated rollout. Byte cursors are file positions.
import { constants,closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync } from 'node:fs'
import { decodeCodexLine,codexVisible,decodeCodexLifecycle,plainImage } from './lib/transcript-lib.generated.mjs'
import { LINE_MAX,unreadWords } from './transcript.mjs'

const CHUNK = 1024 * 1024
export const PAGE_BYTES = 64 * CHUNK
const SAME = (a,b) => a.dev === b.dev && a.ino === b.ino
const allowed = (source,st) => st.isFile() && st.nlink === 1 &&
  (!source.identity || SAME(source.identity,st))

// Check the path and opened file, not only the name found by the earlier-history scanner.
export function codexStat(source) {
  try {
    const st = lstatSync(source.path)
    return allowed(source,st) && realpathSync(source.path) === source.path ? st : null
  } catch { return null }
}
function opened(source,fn) {
  const before = codexStat(source)
  if (!before) throw Error('Conversation changed')
  const fd = openSync(source.path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const st = fstatSync(fd)
    if (!allowed(source,st) || !SAME(before,st) || st.size < before.size) throw Error('Conversation changed')
    const result = fn(fd,st.size)
    const after = codexStat(source)
    const end = fstatSync(fd)
    if (!after || !SAME(st,after) || after.size < st.size || !allowed(source,end) || end.size < st.size)
      throw Error('Conversation changed')
    return result
  } finally { closeSync(fd) }
}
function bytes(fd,from,to) {
  const buf = Buffer.allocUnsafe(to-from)
  let n = 0
  while (n < buf.length) {
    const count = readSync(fd,buf,n,buf.length-n,from+n)
    if (!count) throw Error('Conversation changed')
    n += count
  }
  return buf
}
function projection(line,at,long) {
  let record
  if (long) return {bad:true}
  try { record = JSON.parse(line) } catch { return {bad:true} }
  if (!record || typeof record.type !== 'string') return {bad:true}
  const fallback = 'line-'+at
  const lifecycle = decodeCodexLifecycle(line,fallback)
  const decoded = codexVisible(record,true) ? decodeCodexLine(line,fallback) : null
  return {lifecycle,message:decoded && {...decoded,transcriptOrder:at,blocks:decoded.blocks.map(b =>
    b.type === 'image-ref' ? plainImage(b) : b)}}
}
function warning(bad,at) {
  return {id:'murcott-unread',role:'system',blocks:[{type:'text',text:unreadWords(bad),tone:'warning'}],
    timestamp:null,source:'transcript',transcriptOrder:at+1}
}
const terminal = lifecycle => lifecycle && lifecycle.state !== 'working' ? {lifecycle} : {}

export function codexPage(source,limit,before,max = PAGE_BYTES) {
  return opened(source,(fd,size) => {
    const top = Math.min(before ?? size,size)
    const floor = Math.max(0,top-Math.min(max,PAGE_BYTES))
    let pos = top, right = top, end = 0, skip = true, length = 0, pieces = []
    let bad = 0, badAt = 0, latest, hasMore = false, cursor = top
    const messages = []
    function add(buf) {
      if (skip) return
      length += buf.length
      if (length <= LINE_MAX) pieces.push(buf)
      else pieces = []
    }
    function take(at) {
      if (skip) { end = cursor = at; skip = false; return true }
      if (!length) { if (!hasMore) cursor = at; return true }
      const {message,lifecycle,bad:broken} = projection(length <= LINE_MAX ? Buffer.concat(pieces.reverse(),length).toString('utf8') : '',at,length > LINE_MAX)
      latest ??= lifecycle
      if (messages.length === limit && message) hasMore = true
      if (!hasMore) {
        if (message) messages.push(message)
        if (broken) { bad++; badAt = Math.max(badAt,at) }
        // After the last returned message, a later page can skip already inspected quiet records.
        cursor = at
      }
      return !(hasMore && (before !== undefined || latest))
    }
    outer: while (pos > floor) {
      const from = Math.max(floor,pos-CHUNK), buf = bytes(fd,from,pos)
      pos = from
      let hi = buf.length
      for (let nl; hi > 0 && (nl=buf.lastIndexOf(10,hi-1)) >= 0;) {
        add(buf.subarray(nl+1,hi))
        const at = from+nl+1
        if (!take(at)) break outer
        right = at
        hi = nl; pieces = []; length = 0
      }
      add(buf.subarray(0,hi))
    }
    if (pos === 0 && !hasMore && !skip) take(0)
    else if (pos === floor && floor > 0 && !hasMore) {
      hasMore = true
      // If no complete boundary is in range, continue from inside an oversized or unfinished line.
      // A following page skips its trailing fragment; only complete lines are projected.
      if (skip || length > LINE_MAX) {
        cursor = floor
        if (!skip) { bad++; badAt = Math.max(badAt,floor) }
      } else cursor = right
      if (cursor === top) cursor = floor
    }
    // A page cursor is the start of its earliest scanned complete line; no duplicate rows on older pages.
    if (!hasMore) cursor = 0
    if (bad) messages.push(warning(bad,badAt))
    messages.sort((a,b) => a.transcriptOrder-b.transcriptOrder)
    return {end,page:{messages,hasMore,beforeOffset:cursor,
      ...(before === undefined ? terminal(latest) : {}),
      ...(!messages.some(m => m.id !== 'murcott-unread') && bad && !hasMore ? {error:unreadWords(bad)} : {})}}
  })
}

// A forward bite preserves the offset of the last complete line, including quiet records.
// A single very long line is skipped at the next newline rather than allocated in memory.
export function codexAppend(source,from) {
  return opened(source,(fd,size) => {
    const messages = []
    let pos = from, next = from, length = 0, pieces = [], bad = 0, badAt = 0, latest
    function add(buf) {
      length += buf.length
      if (length <= LINE_MAX) pieces.push(buf)
      else pieces = []
    }
    while (pos < size && (pos-from < 8*CHUNK || next === from)) {
      const buf = bytes(fd,pos,Math.min(size,pos+CHUNK))
      let start = 0
      for (let nl; (nl=buf.indexOf(10,start)) >= 0;) {
        add(buf.subarray(start,nl))
        if (length) {
          const {message,lifecycle,bad:broken} = projection(length <= LINE_MAX ? Buffer.concat(pieces,length).toString('utf8') : '',next,length > LINE_MAX)
          if (message) messages.push(message)
          if (lifecycle) latest = lifecycle
          if (broken) { bad++; badAt = next }
        }
        next = pos+nl+1; start=nl+1; pieces=[]; length=0
      }
      add(buf.subarray(start))
      pos += buf.length
    }
    return {messages,next,size,latest,bad,badAt,more:pos<size}
  })
}
export { warning as codexWarning, terminal as terminalLifecycle }
