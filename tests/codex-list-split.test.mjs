import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import test from 'node:test'
import { openEarlier } from '../core/agent/earlier.mjs'

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const filename=n=>'rollout-2026-01-02T03-04-05-'+id(n)+'.jsonl'
const stamp='2026-01-02T03:04:05.000Z'
const later='2026-01-03T03:04:05.000Z'
const line=(type,payload,timestamp=stamp)=>JSON.stringify({timestamp,type,payload})+'\n'
const meta=(n,cwd,extra={})=>line('session_meta',{id:id(n),cwd,source:'cli',history_mode:'paginated',timestamp:stamp,...extra})
const say=(text,role='UserMessage',timestamp=stamp)=>line('event_msg',{type:'item_completed',item:{type:role,content:[{type:'text',text}]}},timestamp)
const noise=n=>line('compacted',{message:'x'.repeat(n)})
const limit='Only part of the Codex history could be scanned.'
const partial='Some Codex history records could not be read.'
const rows=result=>({sessions:result.sessions,issues:result.issues})
const messages=result=>result.issues.map(i=>i.message)
const names=result=>result.sessions.map(s=>s.title).sort()
const titles=n=>Array.from({length:n},(_,i)=>'question '+(i+1)).sort()
async function setup(t,codexLimits,gate) {
  const home=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'mur-codex-memory-')))
  t.after(()=>fs.rm(home,{recursive:true,force:true}))
  const root=join(home,'project'), other=join(home,'other'), codexHome=join(home,'.codex')
  const dir=join(codexHome,'sessions','2026','01','02')
  await Promise.all([fs.mkdir(root),fs.mkdir(other),fs.mkdir(dir,{recursive:true})])
  const places=[{root,id:'project'}],opened=[]
  let bytes=0
  const io={...fs,async open(file,...args) {
    opened.push(file)
    const fd=await fs.open(file,...args)
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...args) {
      if(gate) await gate(file)
      const result=await fd.read(...args);bytes+=result.bytesRead;return result
    }}
  }}
  const fresh=()=>{
    const history=openEarlier({places:()=>places,env:{HOME:home},io,codexLimits})
    t.after(()=>history.close())
    return history
  }
  const history=fresh()
  const path=(n,d=dir)=>join(d,filename(n))
  const write=async(n,body,d=dir)=>{const p=path(n,d);await fs.writeFile(p,body);return p}
  const measure=()=>({opened:opened.length,bytes})
  const delta=previous=>({opened:opened.length-previous.opened,bytes:bytes-previous.bytes})
  async function list(label,h=history) {
    const previous=measure(), result=await h.list(), cost=delta(previous)
    console.log(label,JSON.stringify(cost))
    return {result,cost}
  }
  return {home,root,other,codexHome,dir,places,history,fresh,path,write,measure,delta,list}
}


const splitName=(n,f,day='02')=>'rollout-2026-01-'+day+'T03-04-05-'+id(n)+'_'+id(f)+'.jsonl'
async function split(f,n,part,body,day='02',extra={}) {
  const dir=join(f.codexHome,'sessions','2026','01',day)
  await fs.mkdir(dir,{recursive:true})
  const path=join(dir,splitName(n,part,day))
  await fs.writeFile(path,meta(n,f.root,extra)+body)
  return path
}
const base=(n,offset)=>({history_base:{thread_id:id(n),end_byte_offset:offset,end_ordinal_exclusive:100}})
test('latest rollout, retained title, search cut and lookup across dates',async t=>{
  const f=await setup(t)
  const first=meta(1,f.root)+say('first question')+say('kept answer','AgentMessage')
  await f.write(1,first+say('dropped question'))
  const p=await split(f,1,2,say('new question')+say('new answer','AgentMessage',later),'03',base(1,Buffer.byteLength(first)))
  const a=await f.list('split first')
  assert.equal(a.result.sessions.length,1)
  const r=a.result.sessions[0]
  assert.equal(r.title,'first question')
  assert.equal(r.updatedAt,later)
  assert.equal(r.previewMessages.at(-1).text,'new answer')
  const found=(await f.history.searchSources(null,['codex'],true)).found
  assert.equal(found.length,1)
  assert.deepEqual(found[0].turns.map(m=>m.text),['first question','kept answer','new question','new answer'])
  assert.equal((await f.history.codexConversation(id(1))).path,p)
  assert.deepEqual((await f.list('split unchanged')).cost,{opened:0,bytes:0})
  await fs.appendFile(p,say('another'))
  assert.equal((await f.list('split append')).cost.opened,1)
  const q=await split(f,1,3,say('third'),'04',base(2,99999))
  const b=await f.list('split third')
  assert.equal(b.cost.opened,1)
  assert.equal(b.result.sessions[0].title,'first question')
  await fs.appendFile(f.path(1),say('ignored append'))
  assert.deepEqual((await f.list('split older append')).cost,{opened:0,bytes:0})
  await fs.unlink(f.path(1))
  const c=await f.list('split older deleted')
  assert.equal(c.cost.opened,0)
  assert.equal(c.result.sessions[0].title,'new question')
  await fs.unlink(q)
  assert.deepEqual(rows((await f.list('split newest deleted')).result),rows(await f.fresh().list()))
})
test('cut before first speech and reset exclude old title',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+say('discard'))
  await split(f,1,2,say('mine'),'03',base(1,Buffer.byteLength(meta(1,f.root))))
  assert.deepEqual(names(await f.history.list()),['mine'])
  await split(f,1,3,say('reset'),'04')
  assert.deepEqual(names(await f.history.list()),['reset'])
})
test('silent latest inherits kept first speech and packed latest hides old in default mode',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+say('first'))
  const p=await split(f,1,2,'','03',base(1,99999))
  assert.deepEqual(names(await f.history.list()),['first'])
  await fs.writeFile(p+'.zst',zstdCompressSync(await fs.readFile(p)))
  await fs.unlink(p)
  assert.deepEqual(names(await f.history.list()),[])
  assert.deepEqual(await f.history.codexConversation(id(1)),{refused:'packed'})
})
test('ineligible newest never falls back',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+say('old'))
  const p=await split(f,1,2,say('hidden'),'03',{source:{subagent:{}}})
  assert.deepEqual(names(await f.history.list()),[])
  await fs.writeFile(p,meta(1,f.other)+say('foreign'))
  assert.deepEqual(names(await f.history.list()),[])
  await fs.unlink(p)
  await fs.symlink(f.path(1),p)
  assert.deepEqual(names(await f.history.list()),[])
  await fs.unlink(p)
  await fs.writeFile(p,'{broken}\n')
  assert.deepEqual(names(await f.history.list()),[])
})

test('foreign, missing and cyclic ancestors never expose their own titles',async t=>{
  const f=await setup(t)
  f.places.push({root:f.other,id:'other'})
  await f.write(1,meta(1,f.other)+say('foreign private'))
  await split(f,1,2,say('own'),'03',base(1,99999))
  assert.deepEqual(names(await f.history.list()),['own'])
  await fs.unlink(f.path(1))
  assert.deepEqual(names(await f.history.list()),['own'])
  await f.write(1,meta(1,f.root,base(2,99999))+say('cycle title'))
  assert.deepEqual(names(await f.history.list()),['own'])
})
test('older replacement, shrink and compression refresh only the changed ancestor',async t=>{
  const f=await setup(t)
  let p=await f.write(1,meta(1,f.root)+say('first')+noise(8000))
  const q=await split(f,1,2,say('latest'),'03',base(1,99999))
  await f.list('ancestor first')
  await fs.rename(p,p+'.old')
  await f.write(1,meta(1,f.root)+say('replacement')+noise(8000))
  let a=await f.list('ancestor replaced')
  assert.equal(a.cost.opened,1)
  assert.deepEqual(names(a.result),['replacement'])
  assert.deepEqual(rows(a.result),rows(await f.fresh().list()))
  await fs.writeFile(p,meta(1,f.root)+say('short'))
  a=await f.list('ancestor shrunk')
  assert.equal(a.cost.opened,1)
  assert.deepEqual(names(a.result),['short'])
  assert.deepEqual(rows(a.result),rows(await f.fresh().list()))
  await fs.writeFile(p+'.zst',zstdCompressSync(await fs.readFile(p)))
  await fs.unlink(p)
  // Default mode deliberately cannot open a packed ancestor.
  a=await f.list('ancestor packed default')
  assert.equal(a.cost.opened,0)
  assert.deepEqual(names(a.result),['latest'])
  f.history.selectCodexHome(f.codexHome)
  await f.list('ancestor packed selected')
  await fs.writeFile(q+'.zst',zstdCompressSync(await fs.readFile(q)))
  await fs.unlink(q)
  a=await f.list('latest compressed')
  assert.equal(a.cost.opened,1)
  assert.deepEqual(names(a.result),['short'])
  const h=f.fresh();h.selectCodexHome(f.codexHome)
  assert.deepEqual(rows(a.result),rows(await h.list()))
})
test('title budget failure is temporary and a searched opening is remembered',async t=>{
  const f=await setup(t,{files:1})
  await f.write(1,meta(1,f.root)+say('older'))
  await split(f,1,2,say('temporary'),'03',base(1,99999))
  let a=await f.list('temporary title')
  assert.deepEqual(names(a.result),['temporary'])
  assert.deepEqual(messages(a.result),[limit])
  a=await f.list('completed title')
  assert.deepEqual(names(a.result),['older'])
  assert.deepEqual(a.result.issues,[])
  assert.equal(a.cost.opened,1)
  const g=await setup(t)
  await g.write(1,meta(1,g.root)+say('searched first'))
  await g.history.searchSources(null,['codex'],true)
  await split(g,1,2,say('new'),'03',base(1,99999))
  const b=await g.list('searched parent')
  assert.equal(b.cost.opened,1)
  assert.deepEqual(names(b.result),['searched first'])
})
test('long paginated non-events are ignored but long events still warn',async t=>{
  const f=await setup(t)
  const large='x'.repeat(2500*1024)
  await f.write(1,meta(1,f.root)+line('response_item',{type:'message',content:large})+say('okay'))
  const a=await f.list('large non-event')
  assert.deepEqual(names(a.result),['okay'])
  assert.deepEqual(a.result.issues,[])
  await f.write(2,meta(2,f.root)+line('event_msg',{type:'item_completed',data:large})+say('after event'))
  const b=await f.list('large event')
  assert.deepEqual(names(b.result),['after event','okay'])
  assert.deepEqual(messages(b.result),[partial])
})
test('a head ending at EOF must be resampled after growth',async t=>{
  const f=await setup(t)
  const padding=noise(1900*1024)
  const question=line('event_msg',{type:'item_completed',item:{type:'UserMessage',content:[{type:'text',text:'first'},{type:'image',image_url:'x'.repeat(300*1024)}]}})
  const p=await f.write(1,meta(1,f.root)+padding+question)
  await f.list('head reached end')
  await fs.appendFile(p,say('next')+say('middle','AgentMessage')+noise(400*1024)+say('last'))
  const a=await f.list('head grew')
  assert.deepEqual(rows(a.result),rows(await f.fresh().list()))
  assert.ok(a.result.sessions[0].previewMessages.some(m=>m.text==='next'))
})
test('a tail title remains during a silent tail and a resample',async t=>{
  const f=await setup(t)
  const p=await f.write(1,meta(1,f.root)+noise(1024*1024).repeat(5)+say('my question'))
  await f.list('tail first')
  await fs.appendFile(p,noise(400*1024))
  let a=await f.list('tail silent')
  assert.deepEqual(names(a.result),['my question'])
  assert.deepEqual(a.result.issues,[])
  await fs.appendFile(p,say('reply','AgentMessage'))
  a=await f.list('tail reply')
  assert.deepEqual(names(a.result),['my question'])
  assert.deepEqual(a.result.issues,[])
  const q=await f.write(2,meta(2,f.root)+noise(4096).repeat(1010)+say('near opening'))
  await f.list('resample first')
  await fs.appendFile(q,noise(4096).repeat(200)+say('later title'))
  a=await f.list('resample later')
  assert.deepEqual(names(a.result),['my question','near opening'])
})
test('ineligible files suppress content warnings before and after appending',async t=>{
  const f=await setup(t)
  const p=await f.write(1,meta(1,f.root)+say('hidden')+noise(1024*1024).repeat(3)+meta(1,f.root)+'{broken}\n')
  await f.list('invalid first')
  await fs.appendFile(p,'{broken}\n')
  let a=await f.list('invalid append')
  assert.deepEqual(rows(a.result),rows(await f.fresh().list()))
  assert.deepEqual(a.result.issues,[])
  await f.write(2,meta(2,f.root)+say('other hidden')+line('turn_context',{cwd:f.other})+'{broken}\n')
  a=await f.list('foreign cwd')
  assert.deepEqual(a.result.issues,[])
  assert.deepEqual(names(a.result),[])
})
test('list and search agree on fractional file time',async t=>{
  const f=await setup(t)
  const p=await f.write(1,meta(1,f.root)+say('question'))
  await fs.utimes(p,100.0009,100.0009)
  const a=await f.history.list()
  const b=await f.history.searchSources(null,['codex'],true)
  assert.equal(a.sessions[0].modifiedAt,b.found[0].row.modifiedAt)
})
test('a budget-interrupted opening is reused after becoming an ancestor',async t=>{
  const f=await setup(t,{bytes:5000,decoded:5000})
  await f.write(1,meta(1,f.root)+say('known opening')+noise(10000))
  let a=await f.list('interrupted opening')
  assert.deepEqual(names(a.result),[])
  assert.deepEqual(messages(a.result),[limit])
  await split(f,1,2,say('new speech'),'03',base(1,99999))
  a=await f.list('interrupted ancestor')
  assert.equal(a.cost.opened,1)
  assert.deepEqual(names(a.result),['known opening'])
  assert.deepEqual(a.result.issues,[])
})
