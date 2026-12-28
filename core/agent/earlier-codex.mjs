import { constants } from 'node:fs'
import { isAbsolute, join, normalize, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { createZstdDecompress, constants as zlib } from 'node:zlib'

const rollout = /^rollout-(\d{4}-\d\d-\d\d)T\d\d-\d\d-\d\d-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/i
const levels = [/^\d{4}$/, /^(0[1-9]|1[0-2])$/, /^(0[1-9]|[12]\d|3[01])$/]
const maxHeader = 256 * 1024, maxFile = 16 * 1024 * 1024
const date = s => typeof s === 'string' && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : null
const clean = s => typeof s === 'string' && s.replace(/\s+/gu,' ').trim()
const shorten = (s,n) => s.length <= n ? s : s.slice(0,n-1).replace(/[\uD800-\uDBFF]$/, '') + '…'
const grew = (a,b) => a.dev===b.dev && a.ino===b.ino && b.size>=a.size && b.nlink===1
const unchanged = (a,b) => a.dev===b.dev && a.ino===b.ino && a.size===b.size && a.ctimeMs===b.ctimeMs && a.mtimeMs===b.mtimeMs
const injected = /^(?:# AGENTS\.md instructions\b|<(?:environment_context|permissions instructions|user_instructions|INSTRUCTIONS|app-context|skills_instructions|multi_agent_mode|turn_aborted|subagent_notification|collaboration_mode)\b)/i

function speech(record, paginated) {
  const p = record?.payload
  if (!p) return null
  let role, value
  if (paginated) {
    if (record.type !== 'event_msg' || p.type !== 'item_completed') return null
    const item = p.item
    if (!['UserMessage', 'AgentMessage'].includes(item?.type)) return null
    role = item.type === 'UserMessage' ? 'user' : 'assistant'
    value = Array.isArray(item.content) ? item.content.filter(v => ['text','Text'].includes(v?.type) && typeof v.text === 'string').map(v=>v.text).join(' ') : ''
  } else if (record.type === 'event_msg') {
    if (p.type !== 'user_message' && p.type !== 'agent_message') return null
    role = p.type === 'user_message' ? 'user' : 'assistant'
    value = p.message
  } else if (record.type === 'response_item' && p.type === 'message' &&
             (p.role === 'user' || p.role === 'assistant')) {
    role = p.role
    const kind = role === 'user' ? 'input_text' : 'output_text'
    value = Array.isArray(p.content)
      ? p.content.filter(v => v?.type===kind && typeof v.text==='string').map(v=>v.text).join(' ')
      : p.content
  }
  const text = clean(value)
  if (!text || (!paginated && role==='user' && injected.test(text))) return null
  return { role, text, timestamp:date(record.timestamp) }
}

// Prefer the user-facing event stream. The model-input stream can contain duplicate turns and injected context.
function project(bytes, start, meta, owner, stop, sampled = false, tailStart = Infinity) {
  const records = [], eventRoles = new Set()
  let partial = false, model = null
  for (let pos=start; pos<bytes.length;) {
    stop()
    const tail = pos>=tailStart
    const lf = bytes.indexOf(10,pos), end = lf<0 ? bytes.length : lf
    const line = bytes.subarray(pos,end)
    pos = end+1
    if (meta.history_mode === 'paginated' && lf<0) break
    if (line.length>2*1024*1024) { partial=true; continue }
    if (!line.length) continue
    let record
    try { record=JSON.parse(line.toString('utf8')) } catch { partial=true; continue }
    if (record?.type==='session_meta') return null
    if (record?.type==='turn_context') {
      const p=record.payload
      if (p?.cwd!=null && (typeof p.cwd!=='string' || !owner.aliases.includes(normalize(p.cwd)))) return null
      if (typeof p?.model==='string') model=shorten(p.model,120)
    }
    const message=speech(record,meta.history_mode==='paginated')
    if (!message) continue
    if (records.length>=8192) { partial=true; continue }
    if (message.text.length>65536) { partial=true; message.text=shorten(message.text,65536) }
    const event=record.type==='event_msg'
    if (event) eventRoles.add(message.role)
    records.push({event,message,tail})
  }
  const visible = records.filter(r=>r.event || !eventRoles.has(r.message.role))
  let first = visible.findIndex(r=>r.message.role==='user')
  if (first<0 && sampled) first=visible.findIndex(r=>r.tail && r.message.role==='assistant')
  if (first<0) return sampled ? {empty:true} : null
  const title=visible[first].message
  const turns = visible.slice(meta.history_mode==='paginated' && !sampled ? 0 : first).map(r=>r.message)
  const previews = turns.length>8 ? [turns[0], ...turns.slice(-7)] : turns
  return { partial, turns, summary: {
    title:shorten(title.text,120), titleKind:'fallback',
    ...(title.role==='user' && title.text.length<=640 ? {firstUserPrompt:title.text} : {}),
    createdAt:date(meta.timestamp) ?? turns[0].timestamp, updatedAt:turns.at(-1).timestamp, model,
    branch:typeof meta.git?.branch==='string' ? shorten(meta.git.branch,160) : null,
    messageCount:partial || sampled ? 0 : turns.length, totalTokens:0,
    previewMessages:previews.map(m=>({...m,text:shorten(m.text,640)})),
    previewMessagesTruncated:sampled || partial || turns.length>8 || previews.some(m=>m.text.length>640)
  } }
}

// A compressed stream may expand far beyond its stored size. Limit the decoder window as well as
// the input, output and header. A rejected header stops the producer without opening another path.
async function* unpack(chunks) {
  const input=Readable.from(chunks,{highWaterMark:1})
  const output=createZstdDecompress({chunkSize:16384,highWaterMark:4096,
    params:{[zlib.ZSTD_d_windowLogMax]:24}})
  input.on('error',err=>output.destroy(err))
  input.pipe(output)
  try { yield* output }
  catch (err) { throw Object.assign(Error(),{code:err.code==='EACCES' ? err.code : 'PARTIAL'}) }
  finally {
    input.destroy(); output.destroy()
    await finished(input).catch(()=>{})
  }
}

function registered(header,id,byPath,warn) {
  let record
  try { record=JSON.parse(header.toString('utf8')) } catch { warn({code:'PARTIAL'}); return }
  const meta=record?.payload
  if (record?.type!=='session_meta' || meta?.id!==id || typeof meta.cwd!=='string' ||
      !isAbsolute(meta.cwd) || meta.forked_from_id || meta.parent_thread_id ||
      (meta.source!=null && !['cli','vscode','desktop','app-server'].includes(meta.source))) return
  const owner=byPath.get(normalize(meta.cwd))
  return owner && {owner,meta}
}

// A sampling boundary is not a corrupt record. Discard incomplete rows at either cut.
const chunkSize = 256 * 1024, openingSize = 4 * 1024 * 1024
const completeEnd = bytes => bytes.lastIndexOf(10) + 1
function firstUser(bytes, start, meta, stop) {
  for (let pos=start; pos<bytes.length;) {
    stop()
    const end=bytes.indexOf(10,pos)
    if (end<0) break
    try {
      const record=end-pos<=2*1024*1024 && JSON.parse(bytes.toString('utf8',pos,end))
      if (speech(record,meta.history_mode==='paginated')?.role==='user') return true
    } catch {}
    pos=end+1
  }
  return false
}
async function sample({fd,stat,parts,start,offset,entry,limits,stop,warn}) {
  async function takeAt(pos,len) {
    if (len>limits.bytes || len>limits.decoded) {
      limits.blocked=true
      warn({code:'LIMIT'})
      return null
    }
    const block=Buffer.allocUnsafe(len)
    let read=0
    while (read<len) {
      stop()
      const {bytesRead}=await fd.read(block,read,len-read,pos+read)
      if (!bytesRead) return null
      read+=bytesRead
      limits.bytes-=bytesRead; limits.decoded-=bytesRead
    }
    return block
  }
  let head=Buffer.concat(parts)
  while (!firstUser(head,start,entry.meta,stop) && offset<Math.min(openingSize,stat.size)) {
    const next=await takeAt(offset,Math.min(chunkSize,openingSize-offset,stat.size-offset))
    if (!next) return null
    offset+=next.length
    head=Buffer.concat([head,next])
  }
  const tailFrom=Math.max(offset,stat.size-chunkSize)
  const tail=await takeAt(tailFrom,stat.size-tailFrom)
  if (!tail) return null
  let tailStart=Math.max(0,stat.size-chunkSize)
  if (tailFrom===offset) head=Buffer.concat([head,tail])
  else {
    tailStart=completeEnd(head)
    head=Buffer.concat([head.subarray(0,tailStart),tail.subarray(tail.indexOf(10)<0 ? tail.length : tail.indexOf(10)+1,completeEnd(tail))])
  }
  const data=project(head.subarray(0,completeEnd(head)),start,entry.meta,entry.owner,stop,true,tailStart)
  if (data?.empty) { warn({code:'PARTIAL'}); return null }
  return data
}

async function readCandidate({file,packed,id,byPath,io,stop,limits,warn,search,since,lookup}) {
  if (search) limits.blocked=false
  const before = await io.lstat(file)
  if (!before.isFile() || before.nlink!==1 || !before.size || before.mtimeMs<since || await io.realpath(file)!==file) return
  const fd=await io.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const stat = await fd.stat()
    const sampled=!packed && stat.size>(search ? maxFile : 2*1024*1024)
    if (!(sampled || lookup ? grew(before,stat) : unchanged(before,stat)) || await io.realpath(file)!==file) return
    if (packed && !lookup && stat.size>maxFile) { warn({code:'LIMIT'}); return }
    let offset=0, entry, size=0, start=0
    const parts=[]
    async function* input() {
      while (offset<stat.size) {
        stop()
        const take=Math.min(entry ? 65536 : 4096,stat.size-offset,limits.bytes)
        if (!take) { limits.blocked=true; warn({code:'LIMIT'}); return }
        const buf=Buffer.allocUnsafe(take)
        const {bytesRead}=await fd.read(buf,0,take,offset)
        if (!bytesRead) return
        offset+=bytesRead
        limits.bytes-=bytesRead
        yield buf.subarray(0,bytesRead)
      }
    }
    const chunks=packed ? unpack(input()) : input()
    for await (const block of chunks) {
      stop()
      limits.decoded-=block.length
      size+=block.length
      if (limits.decoded<0 || size>maxFile) { if(limits.decoded<0) limits.blocked=true; warn({code:'LIMIT'}); return }
      parts.push(block)
      if (entry) continue
      const lf=block.indexOf(10)
      start=lf<0 ? size : size-block.length+lf+1
      if (start>maxHeader) { warn({code:'LIMIT'}); return }
      if (lf<0) continue
      entry=registered(Buffer.concat(parts,start-1),id,byPath,warn)
      if (!entry) return
      if (lookup) {
        if (!grew(stat,await fd.stat()) || !grew(stat,await io.lstat(file))) return
        if (await io.realpath(file)!==file || await io.realpath(entry.owner.given)!==entry.owner.root) return
        return {owner:entry.owner,meta:entry.meta,file,packed,identity:{dev:stat.dev,ino:stat.ino}}
      }
      if (sampled) break
      if (stat.size>maxFile || stat.size-offset>limits.bytes) { if(stat.size-offset>limits.bytes) limits.blocked=true; warn({code:'LIMIT'}); return }
    }
    if ((!sampled && offset!==stat.size) || !entry) { if(!limits.blocked) warn({code:'PARTIAL'}); return }
    const {owner,meta}=entry
    if (sampled && search) warn({code:'LIMIT'})
    const data=sampled ? await sample({fd,stat,parts,start,offset,entry,limits,stop,warn}) : project(Buffer.concat(parts,size),start,meta,owner,stop)
    if (!data) return
    const matches=sampled ? grew : unchanged
    if (!matches(stat,await fd.stat()) || !matches(stat,await io.lstat(file)) ||
        await io.realpath(file)!==file || await io.realpath(owner.given)!==owner.root) return
    if (data.partial) warn({code:'PARTIAL'})
    return {owner,stat,turns:search ? data.turns : undefined,row:{
      ...data.summary,agent:'codex',id:'codex:'+id,sessionId:id,executionHostId:'local',
      executionHostPlatform:process.platform,cwd:owner.root,cwdAliases:owner.aliases,
      modifiedAt:stat.mtime.toISOString(),filePath:file,codexHome:null,queuedMessageCount:0,
      subagentTranscriptCount:0,subagent:null,readOnly:true,resumeCommand:''
    }}
  } finally { await fd.close() }
}

export async function codexSources({home,selected,owners,io,stop,search,since,found,warn:report,lookup}) {
  const reported=new Set()
  function warn(err) {
    if (err.code==='ENOENT' || reported.has(err.code)) return
    reported.add(err.code)
    report(err)
  }
  if (!isAbsolute(home)) return warn({code:'EINVAL'})
  const byPath=new Map()
  for (const places of owners.values()) for (const p of places) for (const alias of p.aliases) byPath.set(normalize(alias),p)
  const limits={entries:4096,dirs:256,files:256,bytes:32*1024*1024,decoded:32*1024*1024}
  const exhausted=()=>!lookup && (!limits.files || !limits.bytes || limits.decoded<=0 || (!search && limits.blocked))
  let located=false
  async function visit(dir,parts) {
    stop()
    if (!lookup && (!limits.dirs || !limits.entries)) { warn({code:'LIMIT'}); return }
    const level=parts.length
    const names=[]
    try {
      if (await io.realpath(dir)!==dir) return warn({code:'ELOOP'})
      if(!lookup) limits.dirs--
      for await (const entry of await io.opendir(dir)) {
        stop()
        const match=level===3 ? rollout.exec((selected || lookup) ? entry.name.replace(/\.zst$/,'') : entry.name) : null
        if (level<3 ? entry.isDirectory() && levels[level].test(entry.name) :
          (entry.isFile() || (lookup && entry.isSymbolicLink())) && match && (!lookup || match[2].toLowerCase()===lookup.toLowerCase())) names.push(entry.name)
        if (!lookup && --limits.entries===0) { warn({code:'LIMIT'}); break }
      }
    } catch (err) { stop(); warn(selected && level===0 && err.code==='ENOENT' ? {code:'SOURCE_MISSING'} : err); return }
    const plain=new Set(names)
    for (const name of names.sort().reverse()) {
      stop()
      if (lookup && located) return
      if (exhausted()) { warn({code:'LIMIT'}); break }
      const file=join(dir,name)
      if (level<3) { await visit(file,[...parts,name]); continue }
      const packed=name.endsWith('.zst')
      const stem=packed ? name.slice(0,-4) : name
      if (packed && plain.has(stem)) continue
      const [,day,id]=rollout.exec(stem)
      if (day!==parts.join('-') || (lookup && id.toLowerCase()!==lookup.toLowerCase())) continue
      limits.files--
      if (lookup) located=true
      try {
        const source=await readCandidate({file,packed,id,byPath,io,stop,limits,warn,search,since,lookup})
        if(source) { found.push(source); if(lookup) return }
      } catch (err) { stop(); warn(err) }
    }
  }
  try {
    if ((await io.lstat(home)).isSymbolicLink()) return warn({code:'ELOOP'})
    const real=await io.realpath(home)
    if (selected && real!==resolve(home)) return warn({code:'ELOOP'})
    await visit(join(real,'sessions'),[])
  } catch (err) { stop(); warn(selected && err.code==='ENOENT' ? {code:'SOURCE_MISSING'} : err) }
}
