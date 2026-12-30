// A fresh catalog pass precedes every page, including continuations.
import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { scope } from './said-scope.mjs'
import { fold } from './said.mjs'
import { grew } from './earlier.mjs'

const unavailable = reason => ({kind:'unavailable',reason})
const invalid = () => { throw Object.assign(Error('Invalid search request.'),{code:'invalid_argument'}) }
const obj = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = (v,n) => typeof v === 'string' && v.length > 0 && v.length <= n
const array = (v,ok,n) => Array.isArray(v) && v.length <= n && Array.from(v).every(ok)
const stable = (a,b) => a < b ? -1 : a > b ? 1 : 0
const digest = v => createHash('sha256').update(JSON.stringify(v)).digest('hex')
function validate(r) {
  if (!obj(r) || typeof r.query !== 'string') invalid()
  const f = r.filters ?? {}
  if (r.filters !== undefined && !obj(r.filters) ||
      r.cursor !== undefined && typeof r.cursor !== 'string' ||
      r.limit !== undefined && !Number.isFinite(r.limit) ||
      r.scope !== undefined && !['all','conversation'].includes(r.scope) ||
      r.freshness !== undefined && !['indexed','wait-until-current'].includes(r.freshness) ||
      f.sort !== undefined && !['relevance','newest'].includes(f.sort) ||
      f.agents !== undefined && !array(f.agents,x=>str(x,64),1024) ||
      r.supportedAgents !== undefined && !array(r.supportedAgents,x=>str(x,64),1024) ||
      f.scopePaths !== undefined && !array(f.scopePaths,x=>str(x,4096),64) ||
      r.within !== undefined && (f.scopePaths?.length || !obj(r.within)) ||
      ['debug','titles','supportsQoderHistory','supportsJcodeHistory'].some(k=>r[k]!==undefined && typeof r[k]!=='boolean') ||
      r.namedSessions !== undefined && !array(r.namedSessions,x=>obj(x) && str(x.agent,64) && str(x.sessionId,512) &&
        (x.fit===undefined || [0,1,2,3].includes(x.fit)),512)) invalid()
  if (f.since === undefined) return null
  if (typeof f.since !== 'string') invalid()
  const m=/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d+))?(Z|[+-](\d\d):(\d\d))$/.exec(f.since)
  if (!m || +m[2]<1 || +m[2]>12 || +m[3]<1 || +m[3]>new Date(Date.UTC(+m[1],+m[2],0)).getUTCDate() ||
      +m[4]>23 || +m[5]>59 || +m[6]>59 || +m[9]>23 || +m[10]>59 || !Number.isFinite(Date.parse(f.since))) invalid()
  return Date.parse(f.since) + (/[1-9]/.test((m[7]??'').slice(3)) ? 1 : 0)
}
function split(query) {
  const terms=[],repo=[],path=[]
  let quoted=false
  for(let i=0;i<query.length;) {
    if (/\s/u.test(query[i])) { i++; continue }
    const op=/^(repo|path):/i.exec(query.slice(i,i+5))
    if(op) i+=op[0].length
    let word
    const quote=query[i], end=quote==='"' || quote==="'" ? query.indexOf(quote,i+1) : -1
    if(end>=0){word=query.slice(i+1,end);i=end+1}
    else {const start=i;while(i<query.length && !/\s/u.test(query[i])) i++;word=query.slice(start,i)}
    const value=fold(word.trim()).replace(/\s+/gu,' ')
    if(value) {
      if(op) (op[1].toLowerCase()==='repo'?repo:path).push(value)
      else {
        terms.push(value)
        if(end>=0) quoted=true
      }
    }
  }
  return {terms:[...new Set(terms)],repo,path,singlePhrase:quoted && terms.length===1}
}
const graphemes = new Intl.Segmenter(undefined,{granularity:'grapheme'})
function snippet(text,term,at) {
  // Folded offsets need not line up with the displayed UTF-16 offsets (marks, ligatures, width).
  const it=graphemes.segment(text), context=[], pieces=[]
  let offset=0, before=false, after=false, remaining=45, done=false
  for(const {segment} of it) {
    const next=offset+fold(segment).length
    if(next<=at) {context.push(segment);if(context.length>30){context.shift();before=true}}
    else if(!done || remaining-->0){pieces.push(segment);if(next>=at+term.length) done=true}
    else {after=true;break}
    offset=next
  }
  return (before?'…':'')+context.join('')+pieces.join('')+(after?'…':'')
}
const unspaced=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
function titleFit(title,terms) {
  const t=fold(title), edges=/^[^\p{L}\p{N}\p{M}+#]+|[^\p{L}\p{N}\p{M}+#]+$/gu
  const words=terms.map(x=>x.replace(edges,'')).filter(Boolean)
  if(!words.length || !words.every(w=>{
    for(let i=t.indexOf(w);i>=0;i=t.indexOf(w,i+1)) {
      if(!i || unspaced.test(w) || !/[\p{L}\p{M}\p{N}]/u.test(w[0])) return true
      const prev=Array.from(t.slice(Math.max(0,i-2),i)).at(-1)
      if(!/[\p{L}\p{M}\p{N}]/u.test(prev) || unspaced.test(prev)) return true
    }
    return false
  })) return 0
  return 1
}
function evidence(entry,terms,stop,singlePhrase) {
  const seen=new Set()
  let best=null
  for(const m of entry.messages.values()){
    stop()
    const folded=m.parts.map(p=>p.folded).join(' ')
    const matches=terms.filter(x=>folded.includes(x))
    if(!matches.length) continue
    for(const x of matches) seen.add(x)
    const rank=matches.length===terms.length?3:1
    if(!best || rank>=best.rank) best={m,term:matches[0],at:folded.indexOf(matches[0]),rank}
    // A later reply may quote the whole passage. Keep its first occurrence, whoever wrote it.
    if(singlePhrase) break
  }
  if(!best || seen.size!==terms.length) return null
  const {m,term,at,rank}=best
  return {rank, evidence:{role:m.role,timestamp:m.timestamp,snippet:snippet(m.parts.map(p=>p.text).join(' '),term,at)}}
}
export async function searchPass({req,places,earlier,cache,pages,catalog,historyDays,stop,progress}) {
  const start=performance.now(), since=validate(req), f=req.filters??{}, chosen=scope(places,req.within)
  const quick=result=>({result,status:{phase:'idle',filesDue:0}})
  if(req.within!==undefined && !chosen.length) return quick(unavailable('scope-unknown'))
  const agents=(earlier.codexHome ? ['claude','codex'] : ['claude']).filter(agent =>
    (!f.agents?.length || f.agents.includes(agent)) && (!req.supportedAgents || req.supportedAgents.includes(agent)))
  if(!agents.length) return quick(unavailable('unsupported-agent'))
  const {cursor,...withoutCursor}=req
  if(cursor!==undefined && !/^[a-f0-9-]{36}$/.test(cursor)) return quick({kind:'malformed-cursor'})
  const truncatedQuery=req.query.length>8192, {terms,repo,path,singlePhrase}=split(truncatedQuery?'':req.query)
  if(truncatedQuery || !terms.length && !repo.length && !path.length) {
    if(cursor!==undefined) return quick({kind:'malformed-cursor'})
    return quick({kind:'results',hits:[],page:{cursor:null,hasMore:false},generation:catalog.generation,
      truncated:{candidates:false,snippets:0,query:truncatedQuery,freshness:false},durationMs:performance.now()-start})
  }
  const queryKey=digest(withoutCursor)
  const previous=cursor===undefined ? null : pages.get(cursor)
  if(cursor!==undefined && previous && previous.queryKey!==queryKey) return quick({kind:'malformed-cursor'})
  const explicit=f.scopePaths?.length ? f.scopePaths.filter(isAbsolute) : null
  const roots=req.within!==undefined ? chosen.map(p=>p.root) : explicit
  const cutoff=historyDays ? Date.now()-historyDays*86400000 : -Infinity
  const {found,issues}=await earlier.searchSources(roots,agents,true,Math.max(cutoff,since??-Infinity))
  stop()
  const byId=new Map(), paths=new Set(), fingerprints=[]
  let partial=issues.length>0, filesFailed=0, filesIndexed=0, messagesIndexed=0
  for(const source of found) {
    const {row,stat,owner}=source
    if(!chosen.some(p=>p.id===owner.id && p.root===owner.given)) continue
    if(!stat){partial=true;continue}
    paths.add(row.filePath)
    fingerprints.push([row.filePath,stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs,owner.id,owner.repoName])
    const old=byId.get(row.id)
    if(!old || row.modifiedAt>old.row.modifiedAt || row.modifiedAt===old.row.modifiedAt && row.filePath<old.row.filePath) byId.set(row.id,source)
  }
  // A scoped pass does not evict warm files belonging to another registered scope.
  if(roots===null) cache.keep(paths)
  const generationKey=digest([chosen,roots,fingerprints.sort((a,b)=>stable(JSON.stringify(a),JSON.stringify(b))),issues])
  if(catalog.signature!==generationKey) {catalog.signature=generationKey;catalog.generation++}
  const generation=catalog.generation
  const done=result=>({result,status:{phase:partial?'degraded':'current',filesDue:0,filesIndexed,filesFailed,messagesIndexed,
    degradedRoots:issues.map(i=>({reason:i.message})),lastSweepCompletedAt:Date.now(),generation}})
  if(cursor!==undefined && (!previous || previous.generation!==generation)) return quick({kind:'stale-cursor',generation,...(previous?{expectedGeneration:previous.generation}:{})})
  const named=new Map((req.namedSessions??[]).map(x=>[x.agent+':'+x.sessionId,x.fit??1]))
  const hits=[]
  progress({filesDue:byId.size,generation})
  for(const source of byId.values()){
    stop()
    const {row,owner}=source, modified=Date.parse(row.modifiedAt)
    if(modified < cutoff || since!==null && modified < since) continue
    if(!repo.every(w=>fold(owner.repoName??'').includes(w)) || !path.every(w=>[row.cwd,...row.cwdAliases].some(p=>fold(p).includes(w)))) continue
    let entry
    if (row.agent==='codex') {
      entry={messages:source.turns.map(({role,timestamp,text})=>({role,timestamp,parts:[{text,folded:fold(text)}]}))}
    } else {
      try {entry=await cache.read(source,stop)} catch {stop();partial=true;filesFailed++;continue}
    }
    if(entry.partial || entry.pending){partial=true;filesFailed++}
    if(entry.excluded) continue
    filesIndexed++; messagesIndexed+=entry.messages.size ?? entry.messages.length
    const matched=terms.length?evidence(entry,terms,stop,singlePhrase):null
    const title=terms.length && ((req.titles!==false && titleFit(row.title,terms)) || named.get(row.agent+':'+row.sessionId)>0)
    if(terms.length && !matched && !title) continue
    const score=Math.max(matched?.rank??0,title?2:0)
    hits.push({modified,hit:{agent:row.agent,sessionId:row.sessionId,title:row.title,cwd:row.cwd,branch:row.branch,
      updatedAt:row.updatedAt ?? row.modifiedAt,messageCount:row.messageCount,score,executionHostId:row.executionHostId,
      ...(row.readOnly ? {readOnly:true,source:{presence:'present'}} :
        {source:{presence:'present',filePath:row.filePath},resumeCommand:row.resumeCommand}),
      evidence:matched?.evidence??null}})
  }
  for(const source of byId.values()) {
    stop()
    const file=source.row.filePath, st=await lstat(file).catch(()=>null)
    if(!st || await realpath(file).catch(()=>null)!==file || !grew(source.stat,st))
      return quick(unavailable('not-ready'))
  }
  hits.sort((a,b)=>(f.sort==='newest'?0:b.hit.score-a.hit.score) || b.modified-a.modified || stable(a.hit.sessionId,b.hit.sessionId))
  const limit=Math.min(100,Math.max(1,Number.isInteger(req.limit)?req.limit:20)), offset=previous?.offset??0
  const next=offset+limit<hits.length ? randomUUID() : null
  if(next) {
    pages.set(next,{generation,queryKey,offset:offset+limit})
    if(pages.size>256) pages.delete(pages.keys().next().value)
  }
  return done({kind:'results',hits:hits.slice(offset,offset+limit).map(x=>x.hit),page:{cursor:next,hasMore:!!next},generation,
    truncated:{candidates:partial,snippets:0,query:truncatedQuery,freshness:partial},durationMs:performance.now()-start})
}
