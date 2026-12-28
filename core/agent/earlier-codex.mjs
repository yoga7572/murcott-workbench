import { constants } from 'node:fs'
import { createHash } from 'node:crypto'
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
function recordsIn(bytes, start, meta, stop, cap = 8192, tailStart = Infinity) {
  const records=[], roles=new Set(), cwds=new Set()
  let partial=false, model=null, invalid=false
  for(let pos=start;pos<bytes.length;) {
    stop()
    const tail=pos>=tailStart
    const lf=bytes.indexOf(10,pos), end=lf<0 ? bytes.length : lf
    const line=bytes.subarray(pos,end)
    pos=end+1
    if(meta.history_mode==='paginated' && lf<0) break
    if(line.length>2*1024*1024) { partial=true; continue }
    if(!line.length) continue
    let record
    try { record=JSON.parse(line.toString('utf8')) } catch { partial=true; continue }
    if(record?.type==='session_meta') { invalid=true; continue }
    if(record?.type==='turn_context') {
      const p=record.payload
      if(p?.cwd!=null) {
        if(typeof p.cwd!=='string') invalid=true
        else cwds.add(normalize(p.cwd))
      }
      if(typeof p?.model==='string') model=bounded(p.model,120)
    }
    const message=speech(record,meta.history_mode==='paginated')
    if(!message) continue
    if(records.length>=cap) { partial=true; continue }
    if(message.text.length>65536) { partial=true; message.text=shorten(message.text,65536) }
    const event=record.type==='event_msg'
    if(event) roles.add(message.role)
    records.push({event,message,tail})
  }
  return {records,roles,cwds:[...cwds],partial,invalid,model}
}
const roleBit=role=>role==='user' ? 1 : 2
const maskOf=roles=>[...roles].reduce((bits,role)=>bits|roleBit(role),0)
const visible=(records,mask)=>records.filter(r=>r.event || !(mask&roleBit(r.message.role))).map(r=>r.message)
// Copy the bounded string rather than retaining a slice backed by the original turn.
const bounded=(s,n)=>Buffer.from(shorten(s,n),'utf16le').toString('utf16le')
const preview=m=>({...m,text:bounded(m.text,640)})
// Keep only enough bounded previews to combine the opening with a new ending, for
// each possible event-role preference. No model context or full turns survive.
function compact(messages, previews=new Map()) {
  const show=m=>{
    if(!previews.has(m)) previews.set(m,preview(m))
    return previews.get(m)
  }
  const part=ms=>({count:ms.length,first:ms.length ? show(ms[0]) : null,
    last:ms.slice(-7).map(show),truncated:ms.length>8 || ms.some(m=>m.text.length>640),
    firstLong:ms.length ? ms[0].text.length>640 : false})
  const index=messages.findIndex(m=>m.role==='user')
  return {all:part(messages),user:index<0 ? null : part(messages.slice(index)),
    assistant:(()=>{const i=messages.findIndex(m=>m.role==='assistant');return i<0 ? null : part(messages.slice(i))})()}
}
function joinParts(a,b) {
  if(!a?.count) return b
  if(!b?.count) return a
  const count=a.count+b.count
  const last=[...(a.count<=7 ? [a.first,...a.last.slice(1)] : a.last),
    ...(b.count<=7 ? [b.first,...b.last.slice(1)] : b.last)].slice(-7)
  return {count,first:a.first,last,firstLong:a.firstLong,
    truncated:count>8 || a.truncated || b.truncated}
}
function compactFacts(data) {
  const {records,roles,...facts}=data
  const previews=new Map(), variants=new Map()
  const responseMask=records.reduce((mask,r)=>r.event ? mask : mask|roleBit(r.message.role),0)
  return {...facts,mask:maskOf(roles),count:records.length,
    variants:Array.from({length:4},(_,mask)=>{
      const key=mask&responseMask
      if(!variants.has(key)) variants.set(key,compact(visible(records,key),previews))
      return variants.get(key)
    })}
}
function summaryFor(meta, turns, titlePart, sampled, partial, model) {
  if(!titlePart) return null
  const title=titlePart.first
  const previews=turns.count<=7 ? turns.last : [turns.first,...turns.last]
  return {title:shorten(title.text,120),titleKind:'fallback',
    ...(title.role==='user' && !titlePart.firstLong ? {firstUserPrompt:title.text} : {}),
    createdAt:date(meta.timestamp) ?? turns.first.timestamp,updatedAt:turns.last.at(-1).timestamp,model,
    branch:typeof meta.git?.branch==='string' ? shorten(meta.git.branch,160) : null,
    messageCount:partial || sampled ? 0 : turns.count,totalTokens:0,
    previewMessages:previews,previewMessagesTruncated:sampled || partial || turns.truncated}
}
function contentFacts(meta,head,tail=null,previous=null) {
  const mask=head.mask | (tail?.mask ?? 0), h=head.variants[mask], t=tail?.variants[mask]
  const sampled=Boolean(tail), partial=head.partial || Boolean(tail?.partial)
  let title=h.user ?? t?.user ?? (sampled ? t?.assistant : null)
  const turns=meta.history_mode==='paginated' && !sampled ? h.all :
    h.user ? joinParts(h.user,t?.all) : t?.user ?? (sampled ? t?.assistant : null)
  let titleRole=title?.first.role ?? null
  const titleFromTail=Boolean(title && !h.user)
  const summary=title && summaryFor(meta,turns,title,sampled,partial,tail?.model ?? head.model)
  if(summary && previous?.titleFromTail && previous.titleRole==='user' && !h.user) {
    summary.title=previous.summary.title
    delete summary.firstUserPrompt
    if(previous.summary.firstUserPrompt!==undefined) summary.firstUserPrompt=previous.summary.firstUserPrompt
    titleRole='user'
  }
  return {cwds:[...new Set([...head.cwds,...(tail?.cwds ?? [])])],
    invalid:head.invalid || Boolean(tail?.invalid),partial,summary,titleRole,titleFromTail}
}
function project(bytes,start,meta,owner,stop,sampled=false,tailStart=Infinity) {
  const data=recordsIn(bytes,start,meta,stop,8192,tailStart)
  if(data.invalid || data.cwds.some(cwd=>!owner.aliases.includes(cwd))) return null
  const visible=data.records.filter(r=>r.event || !data.roles.has(r.message.role))
  let first=visible.findIndex(r=>r.message.role==='user')
  if(first<0 && sampled) first=visible.findIndex(r=>r.tail && r.message.role==='assistant')
  if(first<0) return sampled ? {empty:true} : null
  const turns=visible.slice(meta.history_mode==='paginated' && !sampled ? 0 : first).map(r=>r.message)
  const title=compact([visible[first].message]).all
  return {partial:data.partial,turns,
    summary:summaryFor(meta,compact(turns).all,title,sampled,data.partial,data.model)}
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
  catch (err) { throw Object.assign(Error(),{code:['EACCES','SCAN_BUDGET'].includes(err.code) ? err.code : 'PARTIAL'}) }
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

async function readCandidate({file,packed,id,byPath,io,stop,limits,warn,search,since,lookup,recordHeader,onOpen}) {
  if (search) limits.blocked=false
  const before = await io.lstat(file)
  if (!before.isFile() || before.nlink!==1 || !before.size || before.mtimeMs<since || await io.realpath(file)!==file) return
  const fd=await io.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  onOpen?.()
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
      const header=Buffer.concat(parts,start-1)
      if(recordHeader) recordHeader(header,stat)
      entry=registered(header,id,byPath,warn)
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

// A header is file-local evidence, not a cached project registration.
function headerFacts(header,id,warn) {
  let record
  try { record=JSON.parse(header.toString('utf8')) } catch { warn('PARTIAL'); return null }
  const meta=record?.payload
  if(record?.type!=='session_meta' || meta?.id!==id || typeof meta.cwd!=='string' ||
    !isAbsolute(meta.cwd) || meta.forked_from_id || meta.parent_thread_id ||
    (meta.source!=null && !['cli','vscode','desktop','app-server'].includes(meta.source))) return null
  return {id:meta.id,cwd:normalize(meta.cwd),source:meta.source ?? null,
    history_mode:meta.history_mode==='paginated' ? 'paginated' : null,
    timestamp:date(meta.timestamp),git:{branch:typeof meta.git?.branch==='string' ? bounded(meta.git.branch,160) : null}}
}
const fingerprint=bytes=>createHash('sha256').update(bytes).digest('hex')
const identity=stat=>({dev:stat.dev,ino:stat.ino,size:stat.size,mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs})
const limit=limits=>{ limits.blocked=true; return Object.assign(Error('Scan budget exhausted'),{code:'SCAN_BUDGET'}) }
function canOpen(limits) { return limits.files>0 && limits.bytes>0 && limits.decoded>0 && !limits.blocked }
function cachedSource(file,id,stat,owner,content) {
  if(!owner || !content || content.invalid || !content.summary || content.cwds.some(cwd=>!owner.aliases.includes(cwd))) return
  return {owner,stat,row:{...content.summary,previewMessages:content.summary.previewMessages.map(m=>({...m})),agent:'codex',id:'codex:'+id,sessionId:id,executionHostId:'local',
    executionHostPlatform:process.platform,cwd:owner.root,cwdAliases:owner.aliases,
    modifiedAt:new Date(stat.mtimeMs).toISOString(),filePath:file,codexHome:null,queuedMessageCount:0,
    subagentTranscriptCount:0,subagent:null,readOnly:true,resumeCommand:''}}
}

async function listCandidate({file,packed,id,byPath,io,stop,limits,warn,memory,before}) {
  const known=memory.get(file)
  const same=known && unchanged(known.stat,before)
  const growing=known && !packed && before.size>known.stat.size && grew(known.stat,before)
  const oldOwner=known?.header && byPath.get(known.header.cwd)
  const replay=async entry=>{
    for(const code of entry.headerWarnings) warn({code})
    const owner=entry.header && byPath.get(entry.header.cwd)
    if(owner && await io.realpath(owner.given)!==owner.root) return
    if(owner) for(const code of entry.contentWarnings) warn({code})
    return cachedSource(file,id,entry.stat,owner,entry.content)
  }
  if(same && (known.complete || known.headerComplete && !oldOwner)) return replay(known)
  if(growing && known.headerComplete && known.header===null && !known.headerWarnings.length) {
    const current={...known,stat:identity(before)}
    memory.set(file,current)
    return replay(current)
  }
  if(growing && known.headerComplete && known.header && !oldOwner) {
    // The prior content snapshot remains associated with its original size.
    return undefined
  }
  if(!canOpen(limits)) {
    warn({code:'LIMIT'})
    return growing && known.complete ? replay(known) : null
  }
  const fd=await io.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  limits.files--
  const stat=identity(before)
  let entry={stat,header:null,headerComplete:false,headerWarnings:[],contentWarnings:[],complete:false}
  const headerWarn=code=>entry.headerWarnings.push(code)
  const contentWarn=code=>entry.contentWarnings.push(code)
  const sampled=!packed && stat.size>2*1024*1024
  const matches=after=>unchanged(before,after) || sampled && after.size>before.size && grew(before,after)
  const valid=async()=>matches(await fd.stat()) && matches(await io.lstat(file)) && await io.realpath(file)===file
  let append=growing
  const publish=async()=>{
    if(!await valid()) return
    stop()
    memory.set(file,entry)
    return replay(entry)
  }
  async function takeAt(pos,len) {
    if(len>limits.bytes || len>limits.decoded) throw limit(limits)
    const block=Buffer.allocUnsafe(len)
    let n=0
    while(n<len) {
      stop()
      const {bytesRead}=await fd.read(block,n,len-n,pos+n)
      if(!bytesRead) throw Object.assign(Error('Read ended early'),{code:'PARTIAL'})
      n+=bytesRead;limits.bytes-=bytesRead;limits.decoded-=bytesRead
    }
    return block
  }
  try {
    if(!unchanged(before,await fd.stat()) || await io.realpath(file)!==file) return
    if(packed && stat.size>maxFile) { headerWarn('LIMIT');entry.complete=true;return await publish() }
    if(growing && known.sample && oldOwner) {
      const old=known.sample
      const endBytes=await takeAt(Math.max(0,known.stat.size-4096),Math.min(4096,known.stat.size))
      if(fingerprint(endBytes)!==old.digest) append=false
      if(append && old.settled && stat.size-chunkSize>old.offset) {
        const from=Math.max(old.offset,stat.size-chunkSize)
        const bytes=await takeAt(from,stat.size-from)
        const cut=bytes.indexOf(10)+1
        const tail=compactFacts(recordsIn(bytes.subarray(cut || bytes.length,completeEnd(bytes)),0,known.header,stop,8192-old.head.count))
        entry={...known,stat,content:contentFacts(known.header,old.head,tail,known.content),
          contentWarnings:[],sample:{...old,digest:fingerprint(bytes.subarray(-4096)),tail}}
        if(entry.content.partial || !entry.content.summary && !entry.content.invalid) contentWarn('PARTIAL')
        return await publish()
      }
    }
    // Header reading is also used for small files and the initial sample.
    let offset=0,size=0,start=0
    const parts=[]
    async function* input() {
      while(offset<stat.size) {
        stop()
        const take=Math.min(entry.headerComplete ? 65536 : 4096,stat.size-offset,limits.bytes,packed ? Infinity : limits.decoded)
        if(!take) throw limit(limits)
        const buf=Buffer.allocUnsafe(take)
        const {bytesRead}=await fd.read(buf,0,take,offset)
        if(!bytesRead) throw Object.assign(Error('Read ended early'),{code:'PARTIAL'})
        offset+=bytesRead;limits.bytes-=bytesRead
        yield buf.subarray(0,bytesRead)
      }
    }
    for await(const block of packed ? unpack(input()) : input()) {
      stop()
      limits.decoded-=block.length;size+=block.length
      if(limits.decoded<0) throw limit(limits)
      if(size>maxFile) { (entry.headerComplete ? contentWarn : headerWarn)('LIMIT');entry.complete=true;return await publish() }
      parts.push(block)
      if(entry.headerComplete) continue
      const lf=block.indexOf(10)
      start=lf<0 ? size : size-block.length+lf+1
      if(start>maxHeader) { headerWarn('LIMIT');entry.complete=true;return await publish() }
      if(lf<0) continue
      entry.header=headerFacts(Buffer.concat(parts,start-1),id,headerWarn)
      entry.headerComplete=true
      if(!entry.header || !byPath.has(entry.header.cwd)) return await publish()
      if(sampled) break
      if(!packed && (stat.size-offset>limits.bytes || stat.size-offset>limits.decoded)) throw limit(limits)
    }
    if(!entry.headerComplete) {headerWarn('PARTIAL');entry.complete=true;return await publish()}
    if(!sampled) {
      if(offset!==stat.size) throw Object.assign(Error('Read ended early'),{code:'PARTIAL'})
      entry.content=contentFacts(entry.header,compactFacts(recordsIn(Buffer.concat(parts,size),start,entry.header,stop)))
    } else {
      let head=Buffer.concat(parts)
      while(!firstUser(head,start,entry.header,stop) && offset<Math.min(openingSize,stat.size)) {
        const next=await takeAt(offset,Math.min(chunkSize,openingSize-offset,stat.size-offset))
        offset+=next.length;head=Buffer.concat([head,next])
      }
      const from=Math.max(offset,stat.size-chunkSize)
      const bytes=await takeAt(from,stat.size-from)
      let cut=completeEnd(head)
      // In a contiguous sample, the old reader marks rows starting in the
      // physical last 256 KiB as tail rows, even when they overlap the opening.
      const settled=offset>=openingSize || firstUser(head,start,entry.header,stop)
      if(from===offset && stat.size-chunkSize<cut) {
        const wanted=Math.max(start,stat.size-chunkSize)
        const next=head.indexOf(10,wanted-1)
        if(next>=0) cut=next+1
      }
      const headFacts=compactFacts(recordsIn(head.subarray(0,cut),start,entry.header,stop))
      // At a contiguous cut complete any line that straddled the opening.
      const tailBytes=from===offset ? Buffer.concat([head.subarray(cut),bytes]) :
        bytes.subarray(bytes.indexOf(10)+1 || bytes.length)
      const tail=compactFacts(recordsIn(tailBytes.subarray(0,completeEnd(tailBytes)),0,entry.header,stop,8192-headFacts.count))
      entry.content=contentFacts(entry.header,headFacts,tail)
      const ending=bytes.length>=4096 ? bytes.subarray(-4096) : Buffer.concat([head.subarray(-4096),bytes]).subarray(-4096)
      entry.sample={head:headFacts,tail,offset,settled:settled && cut===completeEnd(head),
        digest:fingerprint(ending)}
    }
    entry.complete=true
    if(!entry.content.invalid && (entry.content.partial || sampled && !entry.content.summary)) contentWarn('PARTIAL')
    return await publish()
  } catch(err) {
    if(err.code!=='SCAN_BUDGET') throw err
    warn({code:'LIMIT'})
    if(await valid()) {
      stop()
      // Never overwrite a usable older snapshot with an unfinished append.
      if(append && known.complete) return replay(known)
      if(entry.headerComplete || growing && !append) memory.set(file,entry)
    }
  } finally { await fd.close() }
}

export async function codexSources({home,selected,owners,io,stop,search,since,found,warn:report,lookup,memory,options}) {
  const reported=new Set()
  function warn(err) {
    if (err.code==='ENOENT' || reported.has(err.code)) return
    reported.add(err.code)
    report(err)
  }
  if (!isAbsolute(home)) return warn({code:'EINVAL'})
  const byPath=new Map()
  for (const places of owners.values()) for (const p of places) for (const alias of p.aliases) byPath.set(normalize(alias),p)
  const limits=lookup ? {bytes:32*1024*1024,decoded:32*1024*1024} :
    {entries:4096,dirs:256,files:2048,bytes:64*1024*1024,decoded:64*1024*1024,...options}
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
      const file=join(dir,name)
      if (level<3) { await visit(file,[...parts,name]); continue }
      const packed=name.endsWith('.zst')
      const stem=packed ? name.slice(0,-4) : name
      if (packed && plain.has(stem)) continue
      const [,day,id]=rollout.exec(stem)
      if (day!==parts.join('-') || (lookup && id.toLowerCase()!==lookup.toLowerCase())) continue
      if (lookup) located=true
      try {
        let source
        if(lookup || !memory) source=await readCandidate({file,packed,id,byPath,io,stop,limits,warn,search,since,lookup})
        else {
          const before=await io.lstat(file)
          if(!before.isFile() || before.nlink!==1 || !before.size || before.mtimeMs<since || await io.realpath(file)!==file) continue
          if(!search) source=await listCandidate({file,packed,id,byPath,io,stop,limits,warn,memory,before})
          else {
            const known=memory.get(file)
            if(known?.headerComplete && (unchanged(known.stat,before) || !packed && before.size>known.stat.size && grew(known.stat,before) && !known.headerWarnings.length) &&
              (!known.header || !byPath.has(known.header.cwd))) {
              for(const code of known.headerWarnings) warn({code})
              continue
            }
            if(!limits.files || !limits.bytes || limits.decoded<=0) {warn({code:'LIMIT'});break}
            let candidate
            source=await readCandidate({file,packed,id,byPath,io,stop,limits,warn,search,since,lookup,
              onOpen(){limits.files--},
              recordHeader(header,stat) {
                if(!unchanged(before,stat)) return
                const warnings=[], facts=headerFacts(header,id,code=>warnings.push(code))
                candidate={stat:identity(before),header:facts,headerComplete:true,headerWarnings:warnings,contentWarnings:[],complete:false}
              }})
            if(candidate && unchanged(before,await io.lstat(file)) && await io.realpath(file)===file) {
              stop();if(!memory.get(file)?.complete) memory.set(file,candidate)
            }
          }
        }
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
