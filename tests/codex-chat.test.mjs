import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import sync from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { zstdCompressSync } from 'node:zlib'
import { openEarlier } from '../core/agent/earlier.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { createNativeChat } from '../core/session/native-chat.mjs'
import { until } from './patience.mjs'

const ID = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0')
const fileName = n => 'rollout-2026-01-02T03-04-05-' + ID(n) + '.jsonl'
const ask = (n = 1,more = {}) => ({agent:'codex',sessionId:ID(n),...more})
const words = page => page.messages.map(m=>m.blocks[0].text ?? m.blocks[0].name ?? m.blocks[0].output)
const quiet = text => JSON.stringify({type:'unknown_record',payload:{text}})+'\n'
const item = (text,id='new-item') => JSON.stringify({type:'event_msg',payload:{type:'item_completed',item:{type:'AgentMessage',id,content:[{type:'Text',text}]}}})+'\n'
const marker = type => JSON.stringify({type:'event_msg',payload:{type,turn_id:'new-turn'}})+'\n'
const noDriver = {seats:()=>[]}
const rejected = (chat,p,expected) => assert.rejects(async()=>chat.readSession(p),
  err=>err.code==='invalid_argument' && expected.test(err.message))

async function setup(t,{io=fs,pageBytes,driver=noDriver,load=[1,2,3,4,5]}={}) {
  const home=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'mur-codex-chat-')))
  t.after(()=>fs.rm(home,{recursive:true,force:true}))
  const root=join(home,'project'), codexHome=join(home,'.codex'), dir=join(codexHome,'sessions','2026','01','02')
  await fs.mkdir(root); await fs.mkdir(dir,{recursive:true})
  const places=[{id:'project',root}]
  const file=n=>join(dir,fileName(n))
  const sample=async(n,cwd=root)=>(await fs.readFile(new URL('./codex-fixtures/chat/'+fileName(n),import.meta.url),'utf8')).replaceAll('/work/project',cwd)
  for (const n of load) await fs.writeFile(file(n),await sample(n))
  const history=openEarlier({places:()=>places,env:{HOME:home},io})
  // Late binding lets these tests exercise the old entry point without relying on a new method being present.
  const chat=createNativeChat({driver,codex:id=>history.codexConversation(id),every:1,codexPageBytes:pageBytes})
  t.after(()=>{chat.close();history.close()})
  return {home,root,codexHome,dir,file,places,history,chat,sample}
}

test('the completed item stream supplies only visible chat, tools stay paired and images are sanitized',async t=>{
  const f=await setup(t), page=await f.chat.readSession(ask(1,{limit:100,transcriptPath:f.file(2)}))
  assert.deepEqual(words(page),['first question','looking at it','exec','first output','exec','second output','wait','third output',
    'first answer','question with pictures','exec','fourth output','Conversation interrupted','Context compacted','last question','last answer'])
  assert.equal(page.hasMore,false); assert.equal(page.lifecycle.state,'completed')
  const tools=page.messages.flatMap(m=>m.blocks).filter(b=>b.type==='tool-call'||b.type==='tool-result')
  assert.deepEqual(tools.map(b=>b.callId),['call-1','call-1','call-2','call-2','call-3','call-3','call-4','call-4'])
  assert.ok(tools.filter(b=>b.type==='tool-result').every(b=>typeof b.output==='string'))
  assert.doesNotMatch(JSON.stringify(page),/base64,AAAA|placeholder context the CLI put in/)
  const picture=page.messages.find(m=>m.blocks[0].text==='question with pictures')
  assert.equal(picture.blocks.filter(b=>b.type==='image-ref').length,2)
  const bytes=await fs.readFile(f.file(1))
  for (const m of page.messages) {
    const line=bytes.subarray(m.transcriptOrder,bytes.indexOf(10,m.transcriptOrder))
    assert.doesNotThrow(()=>JSON.parse(line.toString()))
  }
  assert.equal(new Set(page.messages.map(m=>m.id)).size,page.messages.length)
  let beforeOffset, merged=[]
  do {
    const p=await f.chat.readSession(ask(1,{limit:3,...(beforeOffset===undefined?{}:{beforeOffset})}))
    merged=[...p.messages,...merged]
    beforeOffset=p.hasMore?p.beforeOffset:undefined
  } while(beforeOffset!==undefined)
  assert.deepEqual(merged,page.messages)
})

test('a large rollover only reads its tail and a small injected byte budget resumes without dropping a message',async t=>{
  const f=await setup(t,{pageBytes:4096}), raw=await f.sample(1)
  const header=raw.slice(0,raw.indexOf('\n')+1)
  const records=[]
  records.push(item('old answer','old'))
  for(let i=0;i<10;i++) records.push(quiet('x'.repeat(1000)))
  records.push(item('new answer','new'),marker('task_complete'))
  await fs.writeFile(f.file(1),header+records.join(''))
  const original=sync.readSync
  let read=0
  sync.readSync=(...args)=>{const n=original(...args);read+=n;return n};syncBuiltinESMExports()
  try {
    let beforeOffset, merged=[]
    for(let i=0;i<12;i++){
      read=0
      const p=await f.chat.readSession(ask(1,{limit:100,...(beforeOffset===undefined?{}:{beforeOffset})}))
      assert.ok(read<=4096,`read ${read} bytes`)
      merged=[...words(p),...merged]
      if(!p.hasMore) break
      assert.ok(beforeOffset===undefined || p.beforeOffset<beforeOffset)
      beforeOffset=p.beforeOffset
    }
    assert.deepEqual(merged,['old answer','new answer'])
  }finally{sync.readSync=original;syncBuiltinESMExports()}
  // Generate the large file in place; no large fixture in the repository.
  await fs.writeFile(f.file(1),header)
  for(let i=0;i<22;i++) await fs.appendFile(f.file(1),quiet('x'.repeat(1024*1024)))
  for(let i=0;i<5;i++) await fs.appendFile(f.file(1),item('tail '+i,'tail-'+i))
  await fs.appendFile(f.file(1),item('end of large file')+marker('task_complete'))
  const whole=createNativeChat({driver:noDriver,codex:id=>f.history.codexConversation(id)})
  t.after(()=>whole.close())
  read=0
  sync.readSync=(...args)=>{const n=original(...args);read+=n;return n};syncBuiltinESMExports()
  try {
    const page=await whole.readSession(ask(1,{limit:2}))
    assert.deepEqual(words(page),['tail 4','end of large file']);assert.equal(page.lifecycle.state,'completed')
    assert.equal(page.hasMore,true);assert.ok(read<=1024*1024)
  }finally{sync.readSync=original;syncBuiltinESMExports()}
  assert.ok((await fs.stat(f.file(1))).size>20*1024*1024)
})

test('malformed complete lines are counted; an unknown record and unfinished last line are not',async t=>{
  const f=await setup(t)
  await fs.appendFile(f.file(1),'bad json\n{}\n'+quiet('ignored')+'{"half":')
  const page=await f.chat.readSession(ask(1,{limit:100}))
  assert.match(words(page).find(w=>w?.includes('格式')),/2 行/)
  const writing=await f.chat.readSession(ask(4))
  assert.deepEqual(words(writing),['still going','half way'])
  assert.equal(writing.lifecycle,undefined)
  await fs.appendFile(f.file(1),'true}\n'+marker('task_started'))
  assert.equal((await f.chat.readSession(ask())).lifecycle,undefined)
})

test('a complete line longer than 32 MiB is skipped and counted without losing the following message',async t=>{
  const f=await setup(t,{load:[1]})
  const raw=await f.sample(1), header=raw.slice(0,raw.indexOf('\n')+1)
  await fs.writeFile(f.file(1),header)
  await fs.truncate(f.file(1),Buffer.byteLength(header)+33*1024*1024)
  await fs.appendFile(f.file(1),'\n'+item('after huge line')+marker('task_complete'))
  const page=await f.chat.readSession(ask())
  assert.match(words(page)[0],/1 行/)
  assert.equal(words(page).at(-1),'after huge line')
})

test('subscriptions append completed lines, reauthorize a replacement and stop when the project is removed',async t=>{
  const f=await setup(t), frames=[]
  const stop=await f.chat.subscribe(ask(4),frame=>frames.push(frame));t.after(stop)
  assert.equal(frames[0].type,'snapshot');assert.deepEqual(words(frames[0]),['still going','half way'])
  await fs.appendFile(f.file(4),'"event_msg","payload":{"type":"ignored"}}\n'+item('finished writing')+marker('task_complete'))
  await until(()=>frames.some(frame=>words(frame).includes('finished writing')))
  assert.equal(frames.at(-1).type,'appended')
  assert.equal(frames.at(-1).lifecycle.state,'completed');assert.deepEqual(words(frames.at(-1)),['finished writing'])
  const original=await f.sample(4)
  const header=original.slice(0,original.indexOf('\n')+1)
  await fs.rename(f.file(4),f.file(4)+'.old')
  await fs.writeFile(f.file(4),header+item('replacement answer'))
  await until(()=>frames.some(frame=>frame.type==='replacement'))
  assert.deepEqual(words(frames.find(frame=>frame.type==='replacement')),['replacement answer'])
  f.places.length=0
  await until(()=>frames.at(-1).error)
  assert.deepEqual(frames.at(-1),{type:'snapshot',messages:[],hasMore:false,error:'This Codex conversation is no longer available to read.'})
  const n=frames.length
  await fs.appendFile(f.file(4),item('must not arrive'))
  stop();assert.equal(frames.length,n)
})

test('a switched source is revoked, and an unauthorized replacement never becomes a snapshot',async t=>{
  const f=await setup(t), frames=[]
  const stop=await f.chat.subscribe(ask(),frame=>frames.push(frame)); t.after(stop)
  const raw=await f.sample(1,join(f.home,'unregistered'))
  await fs.writeFile(f.file(1)+'.new',raw)
  await fs.rename(f.file(1)+'.new',f.file(1))
  await until(()=>frames.at(-1).error)
  assert.equal(frames.at(-1).type,'snapshot');assert.deepEqual(frames.at(-1).messages,[])
  const f2=await setup(t), more=[]
  const stop2=await f2.chat.subscribe(ask(),frame=>more.push(frame));t.after(stop2)
  f2.history.selectCodexHome(join(f2.home,'other-profile'))
  await until(()=>more.at(-1).error)
  assert.deepEqual(more.at(-1).messages,[])
})

test('unsubscribe and close during lookup prevent a later subscription from reading',async t=>{
  const f=await setup(t)
  const gate=Promise.withResolvers();let entered=false
  const chat=createNativeChat({driver:noDriver,codex:async id=>{
    entered=true
    await gate.promise
    return f.history.codexConversation(id)
  }})
  const host=createRpcHost(), frames=[]
  chat.register(host); t.after(()=>chat.close())
  const c=host.connection({sendText:s=>frames.push(JSON.parse(s))});t.after(()=>c.onClose())
  const send=(id,method,params,stream)=>c.onText(JSON.stringify({id,method:'nativeChat.'+method,params,stream}))
  const pending=send('a','subscribe',ask(1,{subscriptionId:'delayed'}),true)
  await until(()=>frames.length || entered)
  // The old host rejects Codex before entering the locator.
  assert.equal(frames.length,0)
  await send('cancel','unsubscribe',{subscriptionId:'delayed'})
  assert.equal(frames.find(x=>x.id==='cancel').result.unsubscribed,true)
  gate.resolve();await pending
  assert.deepEqual(frames.filter(x=>x.id==='a').map(x=>x.result),[{type:'end'}])
  const gate2=Promise.withResolvers(), another=createNativeChat({driver:noDriver,codex:()=>gate2.promise})
  const direct=[]
  const pending2=another.subscribe(ask(),frame=>direct.push(frame))
  another.close()
  gate2.resolve(await f.history.codexConversation(ID(1)))
  await pending2
  assert.deepEqual(direct,[])
})

test('helper, program, legacy, compressed and unregistered conversations cannot be read',async t=>{
  const f=await setup(t)
  for(const n of [2,3]) await rejected(f.chat,ask(n),/not available/)
  await rejected(f.chat,ask(5),/Legacy/)
  await fs.writeFile(f.file(1)+'.zst',zstdCompressSync(await fs.readFile(f.file(1))))
  await fs.unlink(f.file(1));f.history.selectCodexHome(f.codexHome)
  await rejected(f.chat,ask(1),/Compressed/)
  await fs.writeFile(f.file(4),await f.sample(4,join(f.home,'unregistered')))
  await rejected(f.chat,ask(4),/not available/)
  await rejected(f.chat,{agent:'codex',sessionId:'not-a-uuid'},/not available/)
})

test('the newest matching filename wins; an unauthorized duplicate does not fall back to an older file',async t=>{
  const f=await setup(t,{load:[1]})
  const newer=join(f.dir,fileName(1).replace('T03-04-05','T04-05-06'))
  await fs.writeFile(newer,await f.sample(1,join(f.home,'unregistered')))
  await rejected(f.chat,ask(),/not available/)
  const raw=await f.sample(1),header=raw.slice(0,raw.indexOf('\n')+1)
  await fs.writeFile(newer,header+item('newest copy'))
  assert.deepEqual(words(await f.chat.readSession(ask())),['newest copy'])
})

test('a Claude seat with the same ID reads its own conversation synchronously',async t=>{
  let seats=[]
  const f=await setup(t,{driver:{seats:()=>seats,eventsAfter:()=>[]}})
  const path=join(f.home,ID(1)+'.jsonl')
  await fs.writeFile(path,JSON.stringify({type:'user',uuid:'claude-id',message:{role:'user',content:'claude words'}})+'\n')
  seats=[{id:'seat',sessionId:ID(1),transcriptPath:path}]
  const page=f.chat.readSession({agent:'claude',sessionId:ID(1)})
  assert.equal(page instanceof Promise,false);assert.deepEqual(words(page),['claude words'])
  assert.equal(words(await f.chat.readSession(ask()))[0],'first question')
})

test('the actual read layers only open session rollouts, never credentials or configuration',async t=>{
  const opens=[]
  const f=await setup(t,{io:{...fs,async open(path,...args){opens.push(path);return fs.open(path,...args)}}})
  await fs.writeFile(join(f.codexHome,'auth.json'),'credentials')
  await fs.writeFile(join(f.codexHome,'config.toml'),'configuration')
  await f.history.list()
  await f.history.searchSources(null,['codex'],true)
  assert.ok(opens.length>0 && opens.every(path=>path.startsWith(f.dir+'/')))
  opens.length=0
  const original=sync.openSync
  sync.openSync=(path,...args)=>{opens.push(path);return original(path,...args)};syncBuiltinESMExports()
  try {await f.chat.readSession(ask())}
  finally{sync.openSync=original;syncBuiltinESMExports()}
  assert.ok(opens.length>=2)
  assert.deepEqual([...new Set(opens)],[f.file(1)])
})

test('assemble registers a real nativeChat method even without agents',async t=>{
  const f=await setup(t), stateDir=join(f.home,'state')
  await fs.mkdir(stateDir)
  const {openRepoStore}=await import('../core/repo/store.mjs')
  const db=openRepoStore(join(stateDir,'repo.sqlite'))
  db.addRepo({id:'fixture',path:f.root,displayName:'Notes',badgeColor:'blue',addedAt:1,settings:{kind:'folder'}});db.close()
  const {assemble}=await import('../core/rpc/assemble.mjs')
  const host=createRpcHost(), frames=[]
  const app=await assemble(host,{env:{HOME:f.home,MURCOTT_TERMINALS:'echo'},stateDir})
  t.after(()=>app.close())
  const c=host.connection({sendText:s=>frames.push(JSON.parse(s))});t.after(()=>c.onClose())
  await c.onText(JSON.stringify({id:'1',method:'nativeChat.readSession',params:ask()}))
  assert.equal(frames[0].ok,true); assert.equal(frames[0]._meta.source,'real')
  assert.equal(words(frames[0].result)[0],'first question')
})
