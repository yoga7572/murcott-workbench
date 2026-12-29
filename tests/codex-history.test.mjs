import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openEarlier } from '../core/agent/earlier.mjs'
import { openSaid } from '../core/agent/said-host.mjs'

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0')
const name = n => 'rollout-2026-01-02T03-04-05-'+id(n)+'.jsonl'
const timestamp='2026-01-02T03:04:05.000Z'
const line = (type,payload) => JSON.stringify({timestamp,type,payload})+'\n'
const meta = (n,cwd,extra={})=>line('session_meta',{timestamp,id:id(n),cwd,source:'cli',history_mode:'paginated',...extra})
const speech=(text,role='UserMessage',extra=[])=>line('event_msg',{type:'item_completed',item:{type:role,content:[{type:'text',text},...extra]}})
const noise=n=>line('compacted',{message:'x'.repeat(n)})
const limitMessage='Only part of the Codex history could be scanned.'
async function setup(t,codexLimits) {
  const home=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'mur-codex-history-')))
  t.after(()=>fs.rm(home,{recursive:true,force:true}))
  const root=join(home,'project'), codexHome=join(home,'.codex'), dir=join(codexHome,'sessions','2026','01','02')
  await fs.mkdir(root); await fs.mkdir(dir,{recursive:true})
  const places=[{root,id:'folder',repoId:'r',repoName:'Notes'}], opened=[]
  let bytes=0
  const io={...fs,async open(file,...args) {
    opened.push(file)
    const fd=await fs.open(file,...args)
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...args) {
      const result=await fd.read(...args);bytes+=result.bytesRead;return result
    }}
  }}
  const history=openEarlier({places:()=>places,env:{HOME:home},io,codexLimits})
  const said=openSaid({places:()=>places,config:history.config,codexHome})
  t.after(async()=>{history.close();await said.close()})
  const write=(n,body)=>fs.writeFile(join(dir,name(n)),body)
  async function fixture(n) {
    const raw=await fs.readFile(new URL('./codex-fixtures/history/'+name(n),import.meta.url),'utf8')
    await write(n,raw.replaceAll('/work/project',root))
  }
  return {root,dir,codexHome,history,said,write,fixture,opened,bytes:()=>bytes}
}
test('paginated history counts visible speech, not model context, and accepts a final unfinished row',async t=>{
  const f=await setup(t)
  for(let n=1;n<=5;n++) await f.fixture(n)
  const {sessions,issues}=await f.history.list()
  const one=sessions.find(s=>s.sessionId===id(1))
  assert.ok(one,'sample 1 should be listed')
  assert.equal(one.title,'first question')
  assert.equal(one.messageCount,6)
  assert.deepEqual(one.previewMessages.map(m=>m.text),['first question','looking at it','first answer','question with pictures','last question','last answer'])
  assert.ok(sessions.some(s=>s.sessionId===id(4)))
  assert.ok(sessions.some(s=>s.sessionId===id(5)))
  assert.ok(!sessions.some(s=>[id(2),id(3)].includes(s.sessionId)))
  assert.deepEqual(issues,[])
  assert.deepEqual((await f.said.search({query:'placeholder context the CLI put in'})).hits,[])
  assert.ok((await f.said.search({query:'first question'})).hits.some(h=>h.sessionId===id(1)))
})
test('a large transcript is listed with a bounded physical read and no limit warning',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+speech('first')+noise(1024*1024).repeat(21)+speech('last','AgentMessage'))
  const {sessions,issues}=await f.history.list()
  assert.equal(sessions.length,1,'large transcript should be listed')
  assert.equal(sessions[0].title,'first')
  assert.equal(sessions[0].messageCount,0)
  assert.equal(sessions[0].previewMessagesTruncated,true)
  assert.equal(sessions[0].previewMessages.at(-1).text,'last')
  assert.deepEqual(issues,[])
  assert.ok(f.bytes()<=4*1024*1024+256*1024+4096)
  const {hits,truncated}=await f.said.search({query:'last'})
  assert.ok(hits.length)
  assert.equal(truncated.candidates,true)
})
test('opening image beyond the head budget uses a visible tail question or answer',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+speech('image question','UserMessage',[{type:'image',image_url:'x'.repeat(5*1024*1024)}])+noise(1024*1024).repeat(17)+speech('fallback question')+speech('last','AgentMessage'))
  await f.write(2,meta(2,f.root)+speech('wrong head answer','AgentMessage')+noise(1024*1024).repeat(5)+speech('answer only','AgentMessage'))
  const {sessions,issues}=await f.history.list()
  assert.deepEqual(sessions.map(s=>s.title).sort(),['answer only','fallback question'])
  assert.equal(sessions.find(s=>s.sessionId===id(2)).firstUserPrompt,undefined)
  assert.deepEqual(issues,[])
  assert.ok(f.bytes()<=2*(4*1024*1024+256*1024+4096))
})
test('list byte exhaustion never skips an unfit newer transcript to list a tiny older one',async t=>{
  const f=await setup(t,{files:256,bytes:32*1024*1024,decoded:32*1024*1024})
  const chunky=noise(1900*1024)
  await f.write(1,meta(1,f.root)+speech('old small'))
  for(let n=2;n<=22;n++) await f.write(n,meta(n,f.root)+speech('question '+n)+chunky)
  const {sessions,issues}=await f.history.list()
  const nums=sessions.map(s=>Number(s.sessionId.slice(-12))).sort((a,b)=>b-a)
  assert.ok(nums.length>0 && nums.length<21)
  assert.deepEqual(nums,Array.from({length:nums.length},(_,i)=>22-i))
  assert.deepEqual(issues.map(i=>[i.agent,i.message]),[['codex',limitMessage]])
  assert.ok(f.bytes()<=32*1024*1024)
})
test('file count exhaustion preserves newest starting dates with one issue',async t=>{
  const f=await setup(t,{files:256,bytes:32*1024*1024,decoded:32*1024*1024})
  for(let n=1;n<=258;n++) await f.write(n,meta(n,f.root)+speech('question '+n))
  const {sessions,issues}=await f.history.list()
  assert.equal(sessions.length,256)
  assert.ok(sessions.some(s=>s.sessionId===id(258)))
  assert.ok(!sessions.some(s=>s.sessionId===id(1)))
  assert.deepEqual(issues.map(i=>[i.agent,i.message]),[['codex',limitMessage]])
})
test('lookup, list and search never open authentication or configuration files',async t=>{
  const f=await setup(t)
  await f.fixture(1); await f.fixture(4)
  for(const file of ['auth.json','config.toml']) await fs.writeFile(join(f.codexHome,file),'private')
  assert.equal((await f.history.list()).sessions.length,2)
  await f.history.searchSources(null,['codex'],true)
  assert.ok(f.opened.length>0)
  assert.ok(!f.opened.some(p=>/auth\.json|config\.toml/.test(p)))
  f.opened.length=0
  const found=await f.history.codexConversation(id(1))
  assert.equal(found.id,id(1))
  assert.deepEqual(f.opened,[join(f.dir,name(1))])
  assert.ok(!f.opened.some(p=>/auth\.json|config\.toml/.test(p)))
})

test('search still finds the middle of a file larger than the list sampling threshold',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+speech('first')+noise(1024*1024).repeat(3)+speech('middle needle')+noise(1024*1024).repeat(3)+speech('last','AgentMessage'))
  const {sessions,issues}=await f.history.list()
  assert.equal(sessions.length,1,'sampled transcript should be listed')
  assert.equal(sessions[0].messageCount,0)
  assert.deepEqual(issues,[])
  assert.ok(!sessions[0].previewMessages.some(m=>m.text==='middle needle'))
  const {hits,truncated}=await f.said.search({query:'middle needle'})
  assert.ok(hits.some(h=>h.sessionId===id(1)))
  assert.equal(truncated.candidates,false)
})
test('sampled head and tail still reject another metadata row or a foreign working folder',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+speech('first')+noise(1024*1024).repeat(4)+meta(1,f.root)+speech('last'))
  await f.write(2,meta(2,f.root)+speech('first')+line('turn_context',{cwd:f.root+'-other'})+noise(1024*1024).repeat(4)+speech('last'))
  assert.deepEqual((await f.history.list()).sessions,[])
})
test('lookup reads only the newest matching name even after an older copy is registered',async t=>{
  const f=await setup(t)
  await f.fixture(1)
  const newer=join(f.codexHome,'sessions','2026','01','03')
  await fs.mkdir(newer)
  const latest=join(newer,name(1).replace('2026-01-02','2026-01-03'))
  await fs.writeFile(latest,meta(1,f.root)+speech('new copy'))
  assert.equal((await f.history.codexConversation(id(1))).path,latest)
  assert.deepEqual(f.opened,[latest])
  const source=await f.history.codexConversation(id(1))
  f.history.selectCodexHome(f.codexHome)
  assert.equal(source.still(),false)
  await fs.writeFile(latest,meta(1,f.root+'-other')+speech('unregistered'))
  assert.equal(await f.history.codexConversation(id(1)),null)
})

test('paginated count includes completed speech even before the first user title',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root)+speech('welcome','AgentMessage')+speech('my question')+speech('reply','AgentMessage'))
  const [row]=(await f.history.list()).sessions
  assert.ok(row,'paginated transcript should be listed')
  assert.equal(row.title,'my question')
  assert.equal(row.messageCount,3)
  assert.deepEqual(row.previewMessages.map(m=>m.text),['welcome','my question','reply'])
})
test('legacy search keeps the full middle text below its original size cap',async t=>{
  const f=await setup(t)
  await f.write(1,meta(1,f.root,{history_mode:'full'})+line('event_msg',{type:'user_message',message:'first'})+
    noise(1024*1024).repeat(3)+line('event_msg',{type:'agent_message',message:'legacy middle needle'})+
    noise(1024*1024).repeat(3)+line('event_msg',{type:'agent_message',message:'last'}))
  const list=await f.history.list()
  assert.equal(list.sessions[0].messageCount,0)
  assert.deepEqual(list.issues,[])
  const result=await f.said.search({query:'legacy middle needle'})
  assert.ok(result.hits.some(h=>h.sessionId===id(1)))
  assert.equal(result.truncated.candidates,false)
})
