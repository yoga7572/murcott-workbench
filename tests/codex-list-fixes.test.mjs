import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import test from 'node:test'
import { openEarlier } from '../core/agent/earlier.mjs'

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const stamp='2026-01-02T03:04:05.000Z'
const later='2026-01-03T03:04:05.000Z'
const line=(type,payload,timestamp=stamp)=>JSON.stringify({timestamp,type,payload})+'\n'
const meta=(n,cwd,extra={})=>line('session_meta',{id:id(n),cwd,source:'cli',history_mode:'paginated',timestamp:stamp,...extra})
const say=(text,role='UserMessage',timestamp=stamp)=>line('event_msg',{type:'item_completed',item:{type:role,content:[{type:'text',text}]}},timestamp)
const noise=n=>line('compacted',{message:'x'.repeat(n)})
const base=(n,body)=>({history_base:{thread_id:id(n),end_byte_offset:Buffer.byteLength(body),end_ordinal_exclusive:100}})
const limit='Only part of the Codex history could be scanned.'
const partial='Some Codex history records could not be read.'
const MB=1024*1024, KB=1024
const issues=r=>r.issues.map(x=>x.message)
const titles=r=>r.sessions.map(x=>x.title).sort()
const words=turns=>turns.map(x=>x.text)
const rows=r=>({sessions:r.sessions,issues:r.issues})

async function setup(t,limits,selected=true) {
  const home=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'mur-codex-fixes-')))
  t.after(()=>fs.rm(home,{recursive:true,force:true}))
  const root=join(home,'project'),other=join(home,'other'),codexHome=join(home,'.codex')
  await Promise.all([fs.mkdir(root),fs.mkdir(other),fs.mkdir(codexHome)])
  const calls=[]
  const io={...fs,async open(path,...args) {
    const fd=await fs.open(path,...args), call={path,bytes:0}
    calls.push(call)
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...args) {
      const result=await fd.read(...args);call.bytes+=result.bytesRead;return result
    }}
  }}
  function fresh(scanLimits) {
    const h=openEarlier({places:()=>[{root,id:'project'},{root:other,id:'other'}],env:{HOME:home},io,codexLimits:scanLimits})
    if(selected) h.selectCodexHome(codexHome)
    t.after(()=>h.close())
    return h
  }
  const h=fresh(limits)
  async function write(n,part,day,body,packed=false) {
    const dir=join(codexHome,'sessions','2026','01',day)
    await fs.mkdir(dir,{recursive:true})
    const path=join(dir,'rollout-2026-01-'+day+'T03-04-05-'+id(n)+(part===n?'':'_'+id(part))+'.jsonl'+(packed?'.zst':''))
    await fs.writeFile(path,packed?zstdCompressSync(body):body)
    await fs.utimes(path,1767410000,1767410000)
    return path
  }
  async function equalFresh() {
    let r
    for(let i=0;i<5;i++) {
      r=await h.list()
      if(!issues(r).includes(limit)) break
    }
    assert.deepEqual(rows(r),rows(await fresh().list()))
    return r
  }
  const search=()=>h.searchSources(null,['codex'],true)
  return {h,root,other,write,fresh,equalFresh,search,calls}
}

test('F1 opening remembered before the first message grows into a retained title',async t=>{
  const f=await setup(t)
  const head=meta(1,f.root), kept=head+say('first')
  const a=await f.write(1,1,'02',head)
  assert.deepEqual(titles(await f.h.list()),[])
  await fs.appendFile(a,say('first')+say('dropped'))
  const b=await f.write(1,2,'03',meta(1,f.root,base(1,kept)))
  const first=await f.equalFresh()
  assert.deepEqual(titles(first),['first'])
  await fs.appendFile(b,say('again'))
  for(let i=0;i<2;i++) {
    const r=await f.equalFresh()
    assert.deepEqual(titles(r),['first'])
    assert.deepEqual(words(r.sessions[0].previewMessages),['first','again'])
  }
})

test('F2 a file that cannot fit does not block smaller retained files',async t=>{
  const f=await setup(t,{bytes:MB})
  for(let n=1;n<=4;n++) {
    const kept=meta(n,f.root)+say('first '+n)
    await f.write(n,n,'02',kept+say('dropped'))
    await f.write(n,n+10,'04',meta(n,f.root,base(n,kept))+say('again '+n))
  }
  await f.write(99,99,'03',meta(99,f.root)+say('other')+noise(900*KB).repeat(3))
  const start=f.calls.length, result=await f.search()
  assert.ok(f.calls.slice(start).reduce((sum,c)=>sum+c.bytes,0)<=MB)
  assert.deepEqual(issues(result),[limit])
  assert.deepEqual(result.found.map(x=>x.row.title).sort(),['first 1','first 2','first 3','first 4'])
  for(const x of result.found) {
    const n=Number(x.row.sessionId.slice(-12))
    assert.deepEqual(words(x.turns),['first '+n,'again '+n])
  }
  // The oversized search file still fits the list's opening-and-tail sample.
  await f.equalFresh()
})

test('F2 genuinely exhausted budget remains bounded and reports LIMIT',async t=>{
  const f=await setup(t,{bytes:8*KB})
  const kept=meta(1,f.root)+say('first')+noise(3*KB)
  await f.write(1,1,'02',kept)
  await f.write(1,2,'03',meta(1,f.root,base(1,kept))+say('again')+noise(3*KB))
  const start=f.calls.length, result=await f.search()
  assert.ok(f.calls.slice(start).reduce((sum,c)=>sum+c.bytes,0)<=8*KB)
  assert.ok(issues(result).includes(limit))
  await f.equalFresh()
})

async function packedChain(f,extra={},cwd=f.root) {
  const kept=meta(1,f.root)+say('first')+say('reply','AgentMessage')
  await f.write(1,1,'02',kept+say('dropped'))
  const body=meta(1,cwd,{...base(1,kept),...extra})+noise(MB).repeat(18)
  const path=await f.write(1,2,'03',body,true)
  return {body,path}
}

test('F3 large silent packed continuation keeps its ancestor title and search cut',async t=>{
  const f=await setup(t)
  const {path}=await packedChain(f)
  const r=await f.search()
  assert.deepEqual(issues(r),[limit])
  assert.deepEqual(r.found.map(x=>x.row.title),['first'])
  assert.deepEqual(words(r.found[0].turns),['first','reply'])
  const check=await f.h.list()
  assert.deepEqual(titles(check),['first'])
  assert.deepEqual(issues(check),[limit])
  assert.deepEqual(words(check.sessions[0].previewMessages),['first'])
  const modified=(await fs.stat(path)).mtime.toISOString()
  assert.equal(check.sessions[0].modifiedAt,modified)
  assert.equal(check.sessions[0].updatedAt,modified)
  await f.equalFresh()
})

test('F3 a known silent packed middle file does not break the chain',async t=>{
  const f=await setup(t),{body}=await packedChain(f)
  await f.h.list()
  await f.write(1,3,'04',meta(1,f.root,base(2,body))+say('newest'))
  const r=await f.equalFresh()
  assert.deepEqual(titles(r),['first'])
  assert.deepEqual(words(r.sessions[0].previewMessages),['first','newest'])
})

test('F3 a large packed file in another project or without a history base remains hidden',async t=>{
  const f=await setup(t)
  await packedChain(f,{},f.other)
  await f.write(2,2,'04',meta(2,f.root)+noise(MB).repeat(18),true)
  assert.deepEqual(titles(await f.h.list()),[])
  assert.deepEqual((await f.search()).found,[])
  await f.equalFresh()
})

test('F3 invalid packed continuations with foreign context or another header remain hidden',async t=>{
  const f=await setup(t)
  for(let n=1;n<=2;n++) {
    const kept=meta(n,f.root)+say('first')
    await f.write(n,n,'02',kept)
    const invalid=n===1 ? line('turn_context',{cwd:f.other}) : meta(n,f.root)
    await f.write(n,n+10,'03',meta(n,f.root,base(n,kept))+invalid+noise(MB).repeat(18),true)
  }
  assert.deepEqual(titles(await f.h.list()),[])
  assert.deepEqual((await f.search()).found,[])
  await f.equalFresh()
})

async function assistantChain(f,padding='',context='') {
  const kept=meta(1,f.root)+say('first')+say('reply','AgentMessage')
  await f.write(1,1,'02',kept)
  await f.write(1,2,'03',meta(1,f.root,base(1,kept))+say('newest words','AgentMessage',later)+padding+context)
}

test('F4 latest assistant-only file contributes its speech and time to list and search',async t=>{
  const f=await setup(t)
  await assistantChain(f)
  const a=await f.h.list()
  assert.deepEqual(titles(a),['first'])
  assert.deepEqual(words(a.sessions[0].previewMessages),['first','newest words'])
  assert.equal(a.sessions[0].updatedAt,later)
  assert.deepEqual(issues(a),[])
  const s=await f.search()
  assert.deepEqual(words(s.found[0].turns),['first','reply','newest words'])
  assert.deepEqual(issues(s),[])
  await f.equalFresh()
})

test('F4 sampled assistant-only latest has no spurious PARTIAL warning',async t=>{
  const f=await setup(t)
  await assistantChain(f,noise(MB).repeat(3))
  const a=await f.h.list()
  assert.deepEqual(issues(a),[])
  assert.deepEqual(words(a.sessions[0].previewMessages),['first','newest words'])
  assert.equal(a.sessions[0].updatedAt,later)
  const s=await f.search()
  assert.deepEqual(words(s.found[0].turns),['first','reply','newest words'])
  await f.equalFresh()
})

test('F4 actual bad rows retain PARTIAL while assistant speech remains visible',async t=>{
  const f=await setup(t)
  await assistantChain(f,noise(MB).repeat(3),'{broken}\n')
  const a=await f.h.list()
  assert.deepEqual(issues(a),[partial])
  assert.deepEqual(words(a.sessions[0].previewMessages),['first','newest words'])
  const s=await f.search()
  assert.deepEqual(issues(s),[partial])
  assert.deepEqual(words(s.found[0].turns),['first','reply','newest words'])
  await f.equalFresh()
})

test('F4 assistant-only latest without an eligible ancestor remains unlisted',async t=>{
  const f=await setup(t)
  const foreign=meta(1,f.other)+say('foreign private')
  await f.write(1,1,'02',foreign)
  await f.write(1,2,'03',meta(1,f.root,base(1,foreign))+say('newest words','AgentMessage'))
  await f.write(2,3,'03',meta(2,f.root,base(2,foreign))+say('only assistant','AgentMessage'))
  await f.write(4,4,'03',meta(4,f.root)+say('no base','AgentMessage'))
  assert.deepEqual(titles(await f.h.list()),[])
  assert.deepEqual((await f.search()).found,[])
  await f.equalFresh()
})

test('F5 own title remains in its chronological preview position',async t=>{
  const f=await setup(t)
  await f.write(1,2,'03',meta(1,f.root,base(1,''))+say('codex says','AgentMessage')+say('my latest')+say('codex ends','AgentMessage'))
  const a=await f.h.list()
  assert.deepEqual(titles(a),['my latest'])
  assert.deepEqual(words(a.sessions[0].previewMessages),['codex says','my latest','codex ends'])
  const s=await f.search()
  assert.deepEqual(words(s.found[0].row.previewMessages),['codex says','my latest','codex ends'])
  await f.equalFresh()
})

test('F5 ancestor title is still prepended to the latest preview',async t=>{
  const f=await setup(t)
  const kept=meta(1,f.root)+say('first')
  await f.write(1,1,'02',kept)
  await f.write(1,2,'03',meta(1,f.root,base(1,kept))+say('codex says','AgentMessage')+say('my latest')+say('codex ends','AgentMessage'))
  assert.deepEqual(words((await f.h.list()).sessions[0].previewMessages),['first','codex says','my latest','codex ends'])
  const s=await f.search()
  assert.deepEqual(words(s.found[0].row.previewMessages),['first','codex says','my latest','codex ends'])
  await f.equalFresh()
})

async function titleBudget(f) {
  const kept=meta(1,f.root)+noise(50*KB).repeat(4)+say('first')
  const parent=await f.write(1,1,'02',kept+noise(100*KB))
  const latest=await f.write(1,2,'04',meta(1,f.root,base(1,kept))+say('again')+noise(100*KB))
  const other=await f.write(2,2,'03',meta(2,f.root)+say('other')+noise(900*KB))
  return {parent,latest,other,cut:Buffer.byteLength(kept)}
}
const cost=(calls,paths)=>calls.map(c=>({file:Object.keys(paths).find(k=>paths[k]===c.path),bytes:c.bytes}))

test('F6 cold search budgets title openings before full latest files',async t=>{
  const f=await setup(t,{bytes:1050*KB})
  const paths=await titleBudget(f)
  const start=f.calls.length, s=await f.search(), read=f.calls.slice(start)
  console.log('F6 cold search',JSON.stringify(cost(read,paths)))
  assert.ok(read.reduce((sum,c)=>sum+c.bytes,0)<=1050*KB)
  assert.deepEqual(s.found.map(x=>x.row.title),['first'])
  assert.deepEqual(words(s.found[0].turns),['first','again'])
  assert.deepEqual(issues(s),[limit])
  await f.equalFresh()
})

test('F6 warm search opens the retained file only once to read its kept turns',async t=>{
  const f=await setup(t)
  const paths=await titleBudget(f)
  const a=f.calls.length
  await f.h.list()
  console.log('F6 warm list',JSON.stringify(cost(f.calls.slice(a),paths)))
  const start=f.calls.length, s=await f.search(), read=f.calls.slice(start)
  console.log('F6 warm search',JSON.stringify(cost(read,paths)))
  // The sole parent read must be exactly the retained byte range, not a title
  // opening (which would read 4096+256 KiB here).
  assert.deepEqual(read.filter(c=>c.path===paths.parent).map(c=>c.bytes),[paths.cut])
  assert.deepEqual(s.found.map(x=>x.row.title).sort(),['first','other'])
  assert.deepEqual(issues(s),[])
  await f.equalFresh()
})

test('F6 cold title opening reads beyond 256 KiB and does not mark partial latest complete',async t=>{
  const f=await setup(t)
  const kept=meta(1,f.root)+noise(100*KB).repeat(5)+say('late first')
  await f.write(1,1,'02',kept)
  await f.write(1,2,'03',meta(1,f.root,base(1,kept))+say('again')+noise(500*KB)+say('last','AgentMessage',later))
  const s=await f.search()
  assert.deepEqual(s.found.map(x=>x.row.title),['late first'])
  assert.deepEqual(words(s.found[0].turns),['late first','again','last'])
  const a=await f.equalFresh()
  assert.deepEqual(words(a.sessions[0].previewMessages),['late first','again','last'])
})

test('F6 title pass leaves conversations outside since unread',async t=>{
  const f=await setup(t)
  const paths=await titleBudget(f)
  const a=f.calls.length
  const s=await f.h.searchSources(null,['codex'],true,Date.parse('2026-02-01'))
  assert.deepEqual(s.found,[])
  assert.deepEqual(f.calls.slice(a),[])
  await f.equalFresh()
})

test('F6 warm search under the same tight budget preserves titles and reports incomplete turns',async t=>{
  const f=await setup(t,{bytes:1050*KB})
  const paths=await titleBudget(f)
  const start=f.calls.length
  await f.equalFresh()
  // The fresh comparison also reads files, so start measuring after it.
  console.log('F6 tight list including fresh comparison',JSON.stringify(cost(f.calls.slice(start),paths)))
  const before=f.calls.length,s=await f.search(),read=f.calls.slice(before)
  console.log('F6 tight warm search',JSON.stringify(cost(read,paths)))
  assert.deepEqual(s.found.map(x=>x.row.title).sort(),['first','other'])
  assert.deepEqual(read.filter(c=>c.path===paths.parent).map(c=>c.bytes),[4096])
  assert.ok(issues(s).includes(limit))
  assert.ok(read.reduce((sum,c)=>sum+c.bytes,0)<=1050*KB)
  await f.equalFresh()
})

test('F6 does not open packed ancestors without a selected folder',async t=>{
  const f=await setup(t,undefined,false)
  const kept=meta(1,f.root)+say('hidden packed')
  const parent=await f.write(1,1,'02',kept,true)
  await f.write(1,2,'03',meta(1,f.root,base(1,kept))+say('latest'))
  const s=await f.search()
  assert.deepEqual(s.found.map(x=>x.row.title),['latest'])
  assert.ok(f.calls.every(c=>c.path!==parent))
  await f.equalFresh()
})

test('F4 latest assistant-only preview keeps the last seven messages after the inherited title',async t=>{
  const f=await setup(t)
  const kept=meta(1,f.root)+say('first')
  await f.write(1,1,'02',kept)
  const latest=Array.from({length:10},(_,i)=>say('assistant '+i,'AgentMessage',later)).join('')
  await f.write(1,2,'03',meta(1,f.root,base(1,kept))+latest)
  const expected=['first',...Array.from({length:7},(_,i)=>'assistant '+(i+3))]
  assert.deepEqual(words((await f.h.list()).sessions[0].previewMessages),expected)
  assert.deepEqual(words((await f.search()).found[0].row.previewMessages),expected)
  await f.equalFresh()
})

test('F1 a growing parent changes the inherited title even after the latest speaks',async t=>{
  const f=await setup(t)
  const header=meta(1,f.root),kept=header+say('first')
  const a=await f.write(1,1,'02',header)
  await f.h.list()
  await fs.appendFile(a,say('first')+say('dropped'))
  const b=await f.write(1,2,'03',meta(1,f.root,base(1,kept)))
  await f.h.list()
  await fs.appendFile(b,say('again'))
  for(let i=0;i<2;i++) {
    const result=await f.equalFresh()
    assert.deepEqual(titles(result),['first'])
    assert.deepEqual(words(result.sessions[0].previewMessages),['first','again'])
  }
})

test('F3 cold list keeps silent packed newest metadata without needing search first',async t=>{
  const f=await setup(t)
  const {path}=await packedChain(f)
  const a=await f.h.list()
  assert.deepEqual(titles(a),['first'])
  assert.deepEqual(words(a.sessions[0].previewMessages),['first'])
  assert.equal(a.sessions[0].updatedAt,(await fs.stat(path)).mtime.toISOString())
  assert.deepEqual(issues(a),[limit])
  await f.equalFresh()
})
