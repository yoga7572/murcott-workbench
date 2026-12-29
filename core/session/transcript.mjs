// The conversation file the CLI writes for itself, read and never written. Which file is told by the hook
// events of a seat this host started; only its own workflow runs folder may be listed. No other conversation is opened.
import { closeSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'
import { basename, dirname, isAbsolute, join, normalize } from 'node:path'

const CHUNK = 1024 * 1024
// One line longer than this is stepped over and counted: a pasted picture is a few megabytes.
export const LINE_MAX = 32 * 1024 * 1024

// A program inside the seat's terminal can write a hook event too, so the name has to be the one the CLI
// gives the file of that very conversation.
export const isTranscript = (path,cli) => typeof path === 'string' && isAbsolute(path) && normalize(path) === path &&
  typeof cli === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(cli) && basename(path) === cli + '.jsonl'

export function sizeOf(path) {
  try { const s = statSync(path); return s.isFile() ? { size: s.size, ino: s.ino } : null } catch { return null }
}
function opened(path,fn) {
  const fd = openSync(path,'r')
  try { return fn(fd,fstatSync(fd).size) } finally { closeSync(fd) }
}
function bytes(fd,from,to) {
  const out = Buffer.allocUnsafe(to - from)
  let n = 0
  while (n < out.length) { const got = readSync(fd,out,n,out.length - n,from + n); if (!got) break; n += got }
  return out.subarray(0,n)
}
const cut = (buf,at,end = at + buf.length) => ({ at, end, text: buf.toString('utf8') })

// Whole lines from `from` on, at most about `max` bytes of them. A line still being written is left for later.
export function linesFrom(path,from,max = 8 * CHUNK) {
  return opened(path,(fd,size) => {
    const lines = []
    let at = from, pos = from, rest = Buffer.alloc(0), long = false
    // Past `max` it goes on only while it has not even one whole line.
    while (pos < size && (pos - from < max || at === from)) {
      const got = bytes(fd,pos,Math.min(size,pos + CHUNK))
      if (!got.length) break
      pos += got.length
      let buf = long ? got : Buffer.concat([rest,got])
      for (let nl; (nl = buf.indexOf(10)) >= 0;) {
        const end = at + nl + 1
        if (long) { const real = pos - buf.length + nl + 1; lines.push({ at, end: real, long: true }); at = real; long = false }
        else { if (nl) lines.push(cut(buf.subarray(0,nl),at,end)); at = end }
        buf = buf.subarray(nl + 1)
      }
      rest = long ? Buffer.alloc(0) : buf
      if (rest.length > LINE_MAX) { long = true; rest = Buffer.alloc(0) }
    }
    return { lines, next: at, size }
  })
}

// Whole lines before `before`, newest first, as long as `take(line)` wants more.
export function linesBack(path,before,take) {
  return opened(path,(fd,size) => {
    let end = Math.min(before ?? size,size), pos = end, tail = Buffer.alloc(0)
    if (before == null) {
      // What stands after the last line break is still being written.
      const last = linesEnd(fd,size)
      end = pos = last
    }
    const top = end
    for (let first = true; pos > 0; first = false) {
      const from = Math.max(0,pos - CHUNK)
      let buf = Buffer.concat([bytes(fd,from,pos),tail])
      pos = from
      if (first && buf.at(-1) === 10) buf = buf.subarray(0,-1)
      for (let nl; (nl = buf.lastIndexOf(10)) >= 0;) {
        const line = buf.subarray(nl + 1)
        if (line.length && take(line.length > LINE_MAX ? { at: from + nl + 1, end: from + nl + 2 + line.length, long: true }
          : cut(line,from + nl + 1,from + nl + 2 + line.length)) === false) return top
        buf = buf.subarray(0,nl)
      }
      tail = buf
      if (from === 0 && buf.length) take(cut(buf,0,buf.length + 1))
    }
    return top
  })
}
function linesEnd(fd,size) {
  for (let to = size; to > 0;) {
    const from = Math.max(0,to - CHUNK), nl = bytes(fd,from,to).lastIndexOf(10)
    if (nl >= 0) return from + nl + 1
    to = from
  }
  return 0
}
export function lineAt(path,at) {
  const { lines } = linesFrom(path,at,1)
  return lines[0]?.at === at && !lines[0].long ? lines[0].text : null
}

const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
// What a line is to a reader: { record } for something said or done, { quiet } for the CLI's own notes
// about itself, { bad } for what this version of the host cannot read. Only the last is counted and shown.
export function readLine(line) {
  if (line.long) return { bad: 'too_long' }
  let r
  try { r = JSON.parse(line.text) } catch { return { bad: 'not_json' } }
  if (!obj(r) || typeof r.type !== 'string') return { bad: 'no_type' }
  if (r.type !== 'user' && r.type !== 'assistant') return { quiet: true, record: r }
  const content = obj(r.message) ? r.message.content : undefined
  if (typeof content !== 'string' && !(Array.isArray(content) && content.every(b => obj(b) && typeof b.type === 'string')))
    return { bad: 'message', version: r.version }
  return { record: r }
}
// What the CLI tells the person outside of any answer: a limit reached and when it goes on, a command it
// does not know, a conversation made shorter. { text, tone } or null.
export function noteOf(r) {
  if (r?.type !== 'system' || r.subtype !== 'informational' || r.isSidechain === true || r.isMeta === true) return null
  if (!['notice','warning','error'].includes(r.level) || typeof r.content !== 'string') return null
  const text = stripVTControlCharacters(r.content).trim()
  return text ? { text: text.slice(0,2000), tone: r.level === 'notice' ? 'neutral' : 'warning' } : null
}
export const interrupted = r => r.type === 'user' && (typeof r.interruptedMessageId === 'string' ||
  (Array.isArray(r.message?.content) ? r.message.content : [{ text: r.message?.content }])
    .some(b => typeof b?.text === 'string' && b.text.startsWith('[Request interrupted by user')))
export const unreadWords = (n,version) => `CLI 的對話檔有 ${n} 行的格式這裡讀不懂，已經略過${version ? `（CLI ${version}）` : ''}。完整內容在終端分頁。`

// What the CLI wrote down about one helper it started: its short name and the call that started it.
export function helperNote(path,id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || !path) return null
  try {
    const file = join(dirname(path),basename(path,'.jsonl'),'subagents','agent-' + id + '.meta.json')
    if (statSync(file).size > 64 * 1024) return null
    const m = JSON.parse(readFileSync(file,'utf8')), text = v => typeof v === 'string' && v ? v : undefined
    return obj(m) ? { label: text(m.description), agentType: text(m.agentType), call: text(m.toolUseId) } : null
  } catch { return null }
}

// Workflow transcripts are nested one level deeper. Resolve the parent of the conversation first
// (temporary folders may themselves be symlinks), but do not follow redirects within its folder.
function workflowFile(path,id,prior) {
  const root = join(dirname(path),basename(path,'.jsonl'),'subagents','workflows')
  const canonicalRoot = join(realpathSync(dirname(path)),basename(path,'.jsonl'),'subagents','workflows')
  if (realpathSync(root) !== canonicalRoot) return null
  const name = 'agent-' + id + '.jsonl', validRun = run => /^wf_[0-9a-f]+-[0-9a-f]+$/.test(run)
  const checked = run => {
    if (!validRun(run)) return null
    const file = join(root,run,name)
    try {
      return realpathSync(file) === join(canonicalRoot,run,name) && sizeOf(file) ? file : null
    } catch { return null }
  }
  // Once located, keep using this file without listing runs again.
  if (prior?.file && dirname(dirname(prior.file)) === root && basename(prior.file) === name) {
    const file = checked(basename(dirname(prior.file)))
    if (file) return file
  }
  for (const run of readdirSync(root,{withFileTypes:true})) {
    if (!run.isDirectory()) continue
    const file = checked(run.name)
    if (file) return file
  }
  return null
}

// Read only newly completed lines. The cursor belongs to this helper, not to the main transcript.
export function helperModel(path,id,prior) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || !path) return prior
  try {
    const flat = join(dirname(path),basename(path,'.jsonl'),'subagents','agent-' + id + '.jsonl')
    const file = sizeOf(flat) ? flat : workflowFile(path,id,prior)
    if (!file) return prior
    const info = sizeOf(file)
    if (!info) return prior
    let seen = prior?.file === file && prior.ino === info.ino && info.size >= prior.size
      ? prior : { file, ino: info.ino, next: 0, size: -1 }
    if (seen.size === info.size) return seen
    seen = { ...seen }
    while (seen.next < info.size) {
      const { lines,next } = linesFrom(file,seen.next)
      for (const line of lines) {
        if (line.long) continue
        try {
          const r = JSON.parse(line.text), model = r?.message?.model
          if (r?.type === 'assistant' && typeof model === 'string' && model.trim() && model !== '<synthetic>') seen.model = model
        } catch { /* A broken line is not model evidence. */ }
      }
      if (next <= seen.next) break
      seen.next = next
    }
    // Retain an incomplete line's offset; try it again when the file grows.
    seen.size = info.size
    return seen
  } catch { return prior }
}
