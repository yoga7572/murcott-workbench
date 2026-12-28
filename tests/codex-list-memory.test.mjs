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

test('400 headers: all 30 personal sessions are listed on the first pass and no files are reopened',async t=>{
  const f=await setup(t)
  const padding='x'.repeat(20*1024)
  for(let n=1;n<=400;n++) await f.write(n,meta(n,f.root,{source:n%13===0?'cli':{subagent:{}},padding})+say('question '+n))
  const a=await f.list('400 first')
  const b=await f.list('400 again')
  assert.equal(a.result.sessions.length,30)
  assert.deepEqual(a.result.issues,[])
  assert.deepEqual(b.cost,{opened:0,bytes:0})
  assert.deepEqual(rows(b.result),rows(a.result))
})

test('a sampled append reads only the ending and old boundary and agrees with a fresh scan',async t=>{
  const f=await setup(t)
  const p=await f.write(1,meta(1,f.root)+say('first')+noise(1024*1024).repeat(3)+say('last','AgentMessage'))
  await f.write(2,meta(2,f.root)+say('unmodified'))
  const a=await f.list('sample first')
  await fs.appendFile(p,say('new','AgentMessage',later))
  await fs.utimes(p,100,100)
  const b=await f.list('sample append')
  assert.equal(b.cost.opened,1)
  assert.ok(b.cost.bytes<=256*1024+4096)
  const one=b.result.sessions.find(s=>s.sessionId===id(1))
  const old=a.result.sessions.find(s=>s.sessionId===id(1))
  assert.equal(one.title,old.title)
  assert.notEqual(one.modifiedAt,old.modifiedAt)
  assert.equal(one.updatedAt,later)
  assert.equal(one.previewMessages.at(-1).text,'new')
  assert.deepEqual(rows(b.result),rows((await f.list('sample fresh',f.fresh())).result))
})

test('small and newly sampled appends have fresh results',async t=>{
  const f=await setup(t)
  const p=await f.write(1,meta(1,f.root)+say('first'))
  await f.list('small first')
  await fs.appendFile(p,say('second','AgentMessage',later))
  const b=await f.list('small append')
  assert.equal(b.cost.opened,1)
  assert.equal(b.cost.bytes,(await fs.stat(p)).size)
  assert.deepEqual(rows(b.result),rows(await f.fresh().list()))
  await fs.appendFile(p,noise(1024*1024).repeat(3)+say('third','AgentMessage',later))
  const c=await f.list('threshold crossed')
  assert.equal(c.cost.opened,1)
  assert.ok(c.cost.bytes<4*1024*1024+256*1024)
  assert.deepEqual(rows(c.result),rows(await f.fresh().list()))
})

test('a subagent append still does not open the file',async t=>{
  const f=await setup(t)
  const p=await f.write(1,meta(1,f.root,{source:{subagent:{}}})+say('hidden'))
  await f.list('child first')
  await fs.appendFile(p,say('hidden later'))
  const result=await f.list('child append')
  assert.deepEqual(result.cost,{opened:0,bytes:0})
  assert.deepEqual(result.result.sessions,[])
})

test('current registration and aliases decide visibility even for remembered content',async t=>{
  const f=await setup(t)
  const alias=join(f.home,'alias')
  await fs.symlink(f.root,alias)
  await f.write(1,meta(1,f.root)+say('registered')+line('turn_context',{cwd:alias}))
  await f.write(2,meta(2,f.other)+say('not yet registered'))
  await f.write(3,meta(3,f.root)+say('always here'))
  assert.deepEqual(names((await f.list('projects first')).result),['always here'])
  f.places[0].root=alias
  let result=await f.list('alias registered')
  assert.deepEqual(names(result.result),['always here','registered'])
  assert.deepEqual(result.cost,{opened:0,bytes:0})
  f.places.length=0
  assert.deepEqual(names((await f.list('removed')).result),[])
  f.places.push({root:f.root,id:'project'})
  result=await f.list('restored')
  assert.deepEqual(names(result.result),['always here'])
  assert.deepEqual(result.cost,{opened:0,bytes:0})
  f.places.push({root:f.other,id:'other'})
  result=await f.list('new registration')
  assert.deepEqual(names(result.result),['always here','not yet registered'])
  assert.equal(result.cost.opened,1)
})

test('selecting another home clears remembered rows and reselecting reads current files',async t=>{
  const f=await setup(t)
  const home=join(f.home,'selected'),dir=join(home,'sessions','2026','01','02')
  await fs.mkdir(dir,{recursive:true})
  await f.write(1,meta(1,f.root)+say('default'))
  await f.write(2,meta(2,f.root)+say('selected'),dir)
  assert.deepEqual(names((await f.list('default')).result),['default'])
  f.history.selectCodexHome(home)
  assert.deepEqual(names((await f.list('selected')).result),['selected'])
  f.history.selectCodexHome('')
  const result=await f.list('default restored')
  assert.deepEqual(names(result.result),['default'])
  assert.equal(result.cost.opened,1)
})

test('switching homes during an opening discards the old scan',async t=>{
  const gate=Promise.withResolvers(), entered=Promise.withResolvers()
  let blocked=true
  const f=await setup(t,undefined,async()=>{if(blocked){entered.resolve();await gate.promise}})
  await f.write(1,meta(1,f.root)+say('old'))
  const home=join(f.home,'selected'),dir=join(home,'sessions','2026','01','02')
  await fs.mkdir(dir,{recursive:true})
  await f.write(2,meta(2,f.root)+say('new'),dir)
  const old=f.history.list()
  await entered.promise
  f.history.selectCodexHome(home)
  blocked=false;gate.resolve()
  assert.deepEqual((await old).sessions,[])
  assert.deepEqual(names((await f.list('switch in flight')).result),['new'])
})

test('42 transcripts exceeding one real budget are progressively completed and then cost zero bytes',async t=>{
  const f=await setup(t)
  const padding=noise(1900*1024)
  for(let n=1;n<=42;n++) await f.write(n,meta(n,f.root)+say('question '+n)+padding)
  const a=await f.list('42 first')
  const nums=a.result.sessions.map(s=>Number(s.sessionId.slice(-12))).sort((a,b)=>b-a)
  assert.ok(nums.length>0 && nums.length<42)
  assert.deepEqual(nums,Array.from({length:nums.length},(_,i)=>42-i))
  assert.deepEqual(messages(a.result),[limit])
  const b=await f.list('42 next')
  assert.ok(b.result.sessions.length>a.result.sessions.length)
  let last=b
  for(let i=0;i<4 && last.result.sessions.length<42;i++) last=await f.list('42 continuation')
  assert.deepEqual(names(last.result),titles(42))
  assert.deepEqual(last.result.issues,[])
  const c=await f.list('42 complete')
  assert.deepEqual(c.cost,{opened:0,bytes:0})
  assert.deepEqual(rows(c.result),rows(last.result))
})

test('a new unfit candidate never hides already remembered older rows',async t=>{
  const f=await setup(t,{bytes:12000,decoded:12000,files:2})
  await f.write(1,meta(1,f.root)+say('old one'))
  await f.write(2,meta(2,f.root)+say('old two'))
  const a=await f.list('budget exactly used')
  assert.deepEqual(a.result.issues,[])
  await f.write(3,meta(3,f.root)+say('unfit')+noise(18000))
  const b=await f.list('unfit new')
  assert.deepEqual(names(b.result),['old one','old two'])
  assert.deepEqual(messages(b.result),[limit])
  assert.equal(b.cost.opened,1)
})

test('replacement, shrink, same-size rewrite and longer in-place rewrite invalidate remembered content',async t=>{
  const f=await setup(t)
  const p=await f.write(1,meta(1,f.root)+say('old old')+noise(1000))
  await f.list('rewrite first')
  await fs.rename(p,p+'.old')
  await f.write(1,meta(1,f.root)+say('replace')+noise(1000))
  let r=await f.list('replacement')
  assert.deepEqual(names(r.result),['replace']); assert.equal(r.cost.opened,1)
  await f.write(1,meta(1,f.root)+say('smaller'))
  r=await f.list('shrink'); assert.deepEqual(names(r.result),['smaller']);assert.equal(r.cost.opened,1)
  await f.write(1,meta(1,f.root)+say('changed'))
  await fs.utimes(p,10,10)
  r=await f.list('same size'); assert.deepEqual(names(r.result),['changed']);assert.equal(r.cost.opened,1)
  await f.write(1,meta(1,f.root)+say('sample old')+noise(1024*1024).repeat(3)+say('old end'))
  await f.list('rewrite sampled first')
  const inode=(await fs.stat(p)).ino
  await f.write(1,meta(1,f.root)+say('sample new')+noise(1024*1024).repeat(4)+say('new end'))
  assert.equal((await fs.stat(p)).ino,inode)
  r=await f.list('long rewrite')
  assert.deepEqual(names(r.result),['sample new'])
  assert.equal(r.cost.opened,1)
  assert.deepEqual(rows(r.result),rows(await f.fresh().list()))
  await fs.unlink(p)
  assert.deepEqual(names((await f.list('removed file')).result),[])
})

test('remembered warnings, incomplete metadata and initially silent files',async t=>{
  const f=await setup(t)
  f.history.selectCodexHome(f.codexHome)
  await f.write(1,meta(1,f.root)+say('question')+'{broken}\n')
  await fs.writeFile(f.path(2)+'.zst',zstdCompressSync(meta(2,f.root)+say('large')+noise(1024*1024).repeat(17)))
  const header=meta(3,f.root), cut=Math.floor(header.length/2)
  const p=await f.write(3,header.slice(0,cut))
  const q=await f.write(4,meta(4,f.root)+noise(600))
  const a=await f.list('warnings first')
  assert.ok(messages(a.result).includes(limit))
  assert.ok(messages(a.result).includes(partial))
  const b=await f.list('warnings repeat')
  assert.deepEqual(b.cost,{opened:0,bytes:0})
  assert.deepEqual(rows(b.result),rows(a.result))
  await fs.appendFile(p,header.slice(cut)+say('completed'))
  await fs.appendFile(q,say('now speaking'))
  const c=await f.list('header and speech complete')
  assert.deepEqual(names(c.result),['completed','now speaking','question'])
  assert.equal(c.cost.opened,2)
})

test('bounded memory evicts least recently used entries',async t=>{
  const f=await setup(t,{cacheEntries:2})
  await f.write(1,meta(1,f.root)+say('one'))
  await f.write(2,meta(2,f.root)+say('two'))
  await f.list('LRU first')
  // The descending filename order read two then one; a dated search touches
  // only two, making one the least recently used before a third is inserted.
  await fs.utimes(f.path(1),100,100);await fs.utimes(f.path(2),200,200)
  await f.list('LRU set dates')
  await f.history.searchSources(null,['codex'],true,150000)
  await f.write(3,meta(3,f.root)+say('three'))
  const r=await f.list('LRU new three')
  assert.deepEqual(names(r.result),['one','three','two'])
  assert.equal(r.cost.opened,2)
})

test('search uses full text and never changes the remembered list results',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+say('question')+noise(1024*1024).repeat(3)+say('middle needle')+noise(1024*1024).repeat(3)+say('end','AgentMessage'))
  await f.write(2,meta(2,f.root,{source:'exec'})+say('excluded'))
  const search=async h=>(await h.searchSources(null,['codex'],true)).found.map(s=>({row:s.row,turns:s.turns}))
  const list=rows((await f.list('search list first')).result)
  const before=f.measure()
  const a=await search(f.history)
  assert.ok(a[0].turns.some(m=>m.text==='middle needle'))
  assert.equal(f.delta(before).opened,1)
  const after=await f.list('after search')
  assert.deepEqual(rows(after.result),list)
  assert.deepEqual(after.cost,{opened:0,bytes:0})
  const h=f.fresh()
  assert.deepEqual(await search(h),a)
  const searchFirst=await f.list('search first then list',h)
  assert.deepEqual(rows(searchFirst.result),list)
  assert.equal(searchFirst.cost.opened,1)
  assert.deepEqual(await search(f.fresh()),a)
})

test('an over-budget append keeps the old row but a detected rewrite does not',async t=>{
  const f=await setup(t,{bytes:300000,decoded:300000,files:10})
  await f.write(1,meta(1,f.root)+say('older')+noise(1024*1024).repeat(3)+say('old end','AgentMessage'))
  await f.list('stale first')
  await f.write(2,meta(2,f.root)+say('newer')+noise(1024*1024).repeat(3)+say('new end','AgentMessage'))
  await fs.appendFile(f.path(1),say('append','AgentMessage',later))
  let r=await f.list('unfit append')
  assert.deepEqual(names(r.result),['newer','older'])
  assert.deepEqual(messages(r.result),[limit])
  assert.notEqual(r.result.sessions.find(s=>s.sessionId===id(1)).updatedAt,later)
  r=await f.list('append completed')
  assert.equal(r.result.sessions.find(s=>s.sessionId===id(1)).updatedAt,later)
  assert.deepEqual(r.result.issues,[])
  // A new transcript consumes most of the budget; the boundary check fits,
  // but a fresh sample cannot. Its old row is not an append snapshot.
  await f.write(3,meta(3,f.root)+say('latest')+noise(1024*1024).repeat(3)+say('latest end','AgentMessage'))
  await f.write(1,meta(1,f.root)+say('rewritten')+noise(1024*1024).repeat(4)+say('rewrite end','AgentMessage'))
  r=await f.list('rewrite boundary differs')
  assert.deepEqual(names(r.result),['latest','newer'])
  assert.deepEqual(messages(r.result),[limit])
})

test('a tail-derived user title is retained when it rolls out of the sample; an assistant title yields to a user',async t=>{
  const f=await setup(t)
  const padding=noise(1024*1024).repeat(5)
  await f.write(1,meta(1,f.root)+padding+say('first tail question')+say('reply','AgentMessage'))
  await f.write(2,meta(2,f.root)+padding+say('assistant only','AgentMessage'))
  const a=await f.list('tail titles first')
  assert.deepEqual(names(a.result),['assistant only','first tail question'])
  await fs.appendFile(f.path(1),noise(512*1024)+say('later question'))
  await fs.appendFile(f.path(2),say('now a question'))
  const b=await f.list('tail titles after append')
  assert.deepEqual(names(b.result),['first tail question','now a question'])
  assert.equal(b.cost.opened,2)
  assert.ok(b.cost.bytes<=2*(256*1024+4096))
  const fresh=await f.fresh().list()
  assert.deepEqual(names(fresh),['later question','now a question'])
  const first=b.result.sessions.find(s=>s.sessionId===id(1))
  assert.equal(first.firstUserPrompt,'first tail question')
  assert.equal(first.previewMessages.at(-1).text,'later question')
})

test('new legacy events change the role preference of remembered head previews just like a fresh scan',async t=>{
  const f=await setup(t)
  const legacy=meta(1,f.root,{history_mode:'full'})
  const response=line('response_item',{type:'message',role:'user',content:[{type:'input_text',text:'response question'}]})
  await f.write(1,legacy+response+noise(1024*1024).repeat(3)+line('event_msg',{type:'agent_message',message:'answer'}))
  const a=await f.list('legacy sample first')
  assert.deepEqual(names(a.result),['response question'])
  await fs.appendFile(f.path(1),line('event_msg',{type:'user_message',message:'event question'},later))
  const b=await f.list('legacy preference changed')
  assert.deepEqual(names(b.result),['event question'])
  assert.deepEqual(rows(b.result),rows(await f.fresh().list()))
  assert.ok(b.cost.bytes<=256*1024+4096)
})
