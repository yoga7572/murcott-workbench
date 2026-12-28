import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { openEarlier } from '../core/agent/earlier.mjs'
import { openSaid } from '../core/agent/said-host.mjs'

const timestamp = '2026-12-26T02:04:09.000Z'
const log = (type,payload) => ({timestamp,type,payload})
const user = message => log('event_msg',{type:'user_message',message})
const answer = message => log('event_msg',{type:'agent_message',message})
const meta = (id,cwd,extra) => log('session_meta',{id,cwd,source:'cli',timestamp,...extra})
const encode = rows => rows.map(r=>typeof r==='string' ? r : JSON.stringify(r)).join('\n')
const filename = id => 'rollout-2026-12-26T02-04-09-'+id+'.jsonl'

async function setup(t,{io=fs,custom=false}={}) {
  const home=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'mur-history-')))
  t.after(()=>fs.rm(home,{recursive:true,force:true}))
  const root=join(home,'notes'), other=join(home,'notes-old')
  await Promise.all([fs.mkdir(root),fs.mkdir(other)])
  const places=[{root,id:'folder',repoId:'r',repoName:'Notes'}]
  const chosen=join(home,custom ? 'independent-codex' : '.codex')
  const dir=join(chosen,'sessions','2026','12','26')
  const env={HOME:home,...(custom ? {CODEX_HOME:chosen} : {})}
  const history=openEarlier({places:()=>places,env,io})
  const app=openSaid({places:()=>places,config:history.config,codexHome:history.codexHome})
  t.after(async()=>{await app.close();history.close()})
  async function write(id,rows,folder=dir) {
    await fs.mkdir(folder,{recursive:true})
    const path=join(folder,filename(id))
    await fs.writeFile(path,encode(rows))
    return path
  }
  return {home,dir,chosen,root,other,places,app,history,write}
}

test('fresh HOME is empty, no provider folders are created, missing workspace remains actionable',async t=>{
  const f=await setup(t)
  const before=await fs.readdir(f.home)
  assert.deepEqual((await f.history.list()).issues,[])
  const result=await f.app.search({query:'example'})
  assert.deepEqual(result.hits,[])
  assert.equal(result.truncated.candidates,false)
  assert.deepEqual(await fs.readdir(f.home),before)
  await fs.mkdir(join(f.home,'.claude','projects'),{recursive:true})
  await fs.mkdir(f.dir,{recursive:true})
  assert.deepEqual((await f.history.list()).issues,[])
  await fs.rename(f.root,f.root+'-moved')
  const {issues}=await f.history.list({scopeOnly:true,scopePaths:[f.root]})
  assert.equal(issues[0].path,f.root)
  assert.match(issues[0].message,/project folder is missing/)
})

test('permission failures reach the panel without native error details or hiding a readable provider',async t=>{
  const io={...fs,realpath(path,...rest) {
    return path.endsWith('.claude') ? Promise.reject(Object.assign(Error('sensitive'),{code:'EACCES'})) : fs.realpath(path,...rest)
  }}
  const f=await setup(t,{io}), id=randomUUID()
  await f.write(id,[meta(id,f.root),user('Visible')])
  const {sessions,issues}=await f.history.list()
  assert.equal(sessions.length,1)
  assert.deepEqual(issues.map(i=>i.agent),['claude'])
  assert.match(issues[0].message,/Permission denied/)
  assert.doesNotMatch(JSON.stringify(issues),/unavailable|sensitive/)
})

test('Codex list and search share scoped speech and expose no actions, raw home, tool or model prompts',async t=>{
  const f=await setup(t,{custom:true}), id=randomUUID(), shadow=randomUUID()
  const path=await f.write(id,[
    meta(id,f.root,{git:{branch:'draft'},base_instructions:{text:'hiddenBase'}}),
    log('turn_context',{cwd:f.root,model:'example-model'}),
    log('response_item',{type:'message',role:'user',content:[{type:'input_text',text:'hiddenInstruction'}]}),
    user('比較這兩個選項'),log('response_item',{type:'function_call_output',output:'hiddenTool'}),
    log('event_msg',{type:'agent_reasoning',text:'hiddenReasoning'}),
    answer('A résumé and a reference'),
    log('response_item',{type:'message',role:'assistant',content:'A résumé and a reference'})
  ])
  const before=await fs.stat(path)
  await f.write(shadow,[meta(shadow,f.root),user('wrong profile')],join(f.home,'.codex','sessions','2026','12','26'))
  const {sessions,issues}=await f.history.list({executionHostId:'runtime:fixture',scopePaths:[f.root],scopeOnly:true})
  assert.deepEqual(issues,[])
  assert.equal(sessions.length,1)
  const [row]=sessions
  assert.equal(row.executionHostId,'runtime:fixture')
  assert.equal(row.id,'codex:'+id)
  assert.equal(row.model,'example-model')
  assert.equal(row.branch,'draft')
  assert.equal(row.messageCount,2)
  assert.deepEqual(row.previewMessages.map(m=>m.text),['比較這兩個選項','A résumé and a reference'])
  assert.equal(row.readOnly,true)
  assert.equal(row.resumeCommand,'')
  assert.equal(row.filePath,'')
  assert.deepEqual(await f.history.match('folder',id),null)
  for (const agent of ['codex','claude']) {
    await assert.rejects(f.history.prepare({...row,filePath:path,agent}),{code:'agent_session_resume_not_authorized'})
  }
  const query={query:'resume',within:{kind:'project',projectKey:'project:r'},filters:{agents:['codex']}}
  const result=await f.app.search(query)
  assert.equal(result.hits.length,1)
  const [hit]=result.hits
  assert.equal(hit.agent,'codex')
  assert.equal(hit.readOnly,true)
  assert.equal(hit.sessionId,id)
  assert.deepEqual(hit.source,{presence:'present'})
  assert.equal(hit.resumeCommand,undefined)
  assert.equal(hit.evidence.role,'assistant')
  assert.match(hit.evidence.snippet,/résumé/)
  assert.doesNotMatch(JSON.stringify([row,hit]),/independent-codex|hidden|wrong profile/)
  for (const text of ['hiddenBase','hiddenTool','hiddenInstruction','hiddenReasoning','wrong profile']) {
    assert.deepEqual((await f.app.search({query:text})).hits,[])
  }
  assert.deepEqual((await f.app.search({...query,filters:{agents:['claude']}})).hits,[])
  assert.deepEqual((await f.app.search({query:'比較',filters:{scopePaths:[f.other]}})).hits,[])
  assert.deepEqual((await f.history.list({scopeOnly:true})).sessions,[])
  assert.equal((await fs.stat(path)).ctimeMs,before.ctimeMs)
  f.places.length=0
  assert.deepEqual((await f.history.list()).sessions,[])
  assert.deepEqual(await f.app.search(query),{kind:'unavailable',reason:'scope-unknown'})
})

test('only dated direct rollouts owned by the registered project, never archives, links, forks or mixed cwd',async t=>{
  const opened=[]
  const f=await setup(t,{io:{...fs,open(path,...args){opened.push(path);return fs.open(path,...args)}}})
  const id=randomUUID(), body=[meta(id,f.root),user('outside')]
  const archive=await f.write(id,body,join(f.chosen,'archived_sessions','2026','12','26'))
  await fs.mkdir(f.dir,{recursive:true})
  await fs.symlink(archive,join(f.dir,filename(id)))
  await fs.writeFile(join(f.dir,filename(id)+'.zst'),encode(body))
  await fs.writeFile(join(f.dir,'nested.jsonl'),encode(body))
  await fs.symlink(join(f.chosen,'archived_sessions','2026'),join(f.chosen,'sessions','2025'))
  for(const fields of [{id:randomUUID()},{cwd:f.other},{source:{subagent:{}}},{source:'exec'},{forked_from_id:id}]) {
    const key=randomUUID()
    await f.write(key,[meta(key,f.root,fields),user('outside')])
  }
  const mixed=randomUUID()
  await f.write(mixed,[meta(mixed,f.root),user('outside'),log('turn_context',{cwd:f.other})])
  const duplicate=randomUUID()
  await f.write(duplicate,[meta(duplicate,f.root),user('outside'),meta(duplicate,f.other)])
  assert.deepEqual((await f.history.list()).sessions,[])
  assert.deepEqual((await f.app.search({query:'outside'})).hits,[])
  assert.equal(opened.length,7)
  assert.ok(opened.every(p=>p.startsWith(f.dir) && !p.includes(id) && p.endsWith('.jsonl')))
})

test('response messages with a malformed line are readable but never presented as a complete count',async t=>{
  const f=await setup(t), id=randomUUID()
  await f.write(id,[meta(id,f.root),
    log('response_item',{type:'message',role:'user',content:'# AGENTS.md instructions for example'}),
    log('response_item',{type:'message',role:'user',content:[{type:'input_text',text:'Find a phrase'}]}),
    '{broken',log('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'Found it'}]})])
  const {sessions,issues}=await f.history.list()
  assert.equal(sessions[0].title,'Find a phrase')
  assert.equal(sessions[0].messageCount,0)
  assert.equal(sessions[0].previewMessagesTruncated,true)
  assert.equal(issues[0].agent,'codex')
  const result=await f.app.search({query:'"found it"'})
  assert.equal(result.hits.length,1)
  assert.equal(result.truncated.candidates,true)
})

test('size cap and project filter reject the body after at most the first metadata block',async t=>{
  let bytes=0
  const byFile=new Map()
  const io={...fs,async open(...args) {
    const [argsFile]=args
    const fd=await fs.open(...args)
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...args) {
      const result=await fd.read(...args); bytes+=result.bytesRead;byFile.set(argsFile,(byFile.get(argsFile)??0)+result.bytesRead);return result
    }}
  }}
  const f=await setup(t,{io})
  const largeId=randomUUID(), outsideId=randomUUID()
  const huge=await f.write(largeId,[meta(largeId,f.root),user('unread'),''])
  await fs.truncate(huge,17*1024*1024)
  const outside=await f.write(outsideId,[meta(outsideId,f.other),user('unread')])
  await fs.truncate(outside,512*1024)
  const {sessions,issues}=await f.history.list()
  assert.deepEqual(sessions.map(s=>s.title),['unread'])
  assert.equal(sessions[0].messageCount,0)
  assert.equal(sessions[0].previewMessagesTruncated,true)
  assert.deepEqual(issues,[])
  assert.ok(byFile.get(huge)<=4096+256*1024)
  assert.ok(byFile.get(outside)<=4096)
  assert.ok(bytes<=8192+256*1024)
})

test('the same UUID in two providers never makes a Codex row eligible for Claude resume or named matches',async t=>{
  const f=await setup(t), id=randomUUID()
  const claude=join(f.home,'.claude','projects',f.root.replace(/[^a-zA-Z0-9]/g,'-'))
  await fs.mkdir(claude,{recursive:true})
  await fs.writeFile(join(claude,id+'.jsonl'),JSON.stringify({type:'user',sessionId:id,cwd:f.root,
    entrypoint:'cli',message:{content:'shared phrase in Claude'}}))
  const path=await f.write(id,[meta(id,f.root),user('shared phrase in Codex')])
  const both=(await f.history.list()).sessions
  assert.deepEqual(both.map(row=>row.id).sort(),['claude:'+id,'codex:'+id])
  assert.equal((await f.history.match('folder',id)).agent,'claude')
  await assert.rejects(f.history.prepare({agent:'claude',sessionId:id,filePath:path}),
    {code:'agent_session_resume_not_authorized'})
  const named=await f.app.search({query:'unrelated',namedSessions:[{agent:'codex',sessionId:id}]})
  assert.deepEqual(named.hits.map(hit=>hit.agent),['codex'])
  const all=await f.app.search({query:'shared phrase'})
  assert.deepEqual(all.hits.map(hit=>hit.agent).sort(),['claude','codex'])
})

test('text outside the bounded preview is searchable and the date filter skips expired records',async t=>{
  const f=await setup(t), id=randomUUID()
  const path=await f.write(id,[meta(id,f.root),user('first'),answer('conversation middle'),
    ...Array.from({length:8},(_,i)=>user('plain follow-up '+i)),answer('latest')])
  const row=(await f.history.list()).sessions[0]
  assert.equal(row.previewMessages.length,8)
  assert.equal(row.previewMessages[0].text,'first')
  assert.equal(row.previewMessages.at(-1).text,'latest')
  assert.equal(row.previewMessagesTruncated,true)
  assert.equal(row.messageCount,11)
  assert.ok(!JSON.stringify(row).includes('conversation middle'))
  const hits=(await f.app.search({query:'middle'})).hits
  assert.equal(hits[0].evidence.snippet,'conversation middle')
  await fs.utimes(path,100,100)
  assert.deepEqual((await f.app.search({query:'middle',filters:{since:'2026-01-01T00:00:00Z'}})).hits,[])
})

test('a transcript replaced during read can never publish a stale Codex preview',async t=>{
  const io={...fs,async open(file,...args) {
    const fd=await fs.open(file,...args)
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...args) {
      const result=await fd.read(...args)
      await fs.rename(file,file+'-old')
      await fs.writeFile(file,'unrelated')
      return result
    }}
  }}
  const f=await setup(t,{io}), id=randomUUID()
  await f.write(id,[meta(id,f.root),user('old content')])
  assert.deepEqual((await f.history.list()).sessions,[])
})

function select(f,home) {
  f.history.selectCodexHome(home)
  f.app.selectCodexHome(f.history.codexHome,f.history.codexSelected)
}
async function packed(f,rows,{home=f.chosen,cwd=f.root,id=randomUUID()}={}) {
  const directory=join(home,'sessions','2026','12','26')
  await fs.mkdir(directory,{recursive:true})
  const path=join(directory,filename(id)+'.zst')
  await fs.writeFile(path,zstdCompressSync(encode([meta(id,cwd),...rows])))
  return path
}

test('only an explicit history source admits packed speech and never unions a second profile',async t=>{
  const f=await setup(t,{custom:true}), home=join(f.home,'.chosen')
  const id=randomUUID()
  await f.write(id,[meta(id,f.root),user('default')])
  await packed(f,[user('no automatic decompression')])
  const file=await packed(f,[user('alternate'),answer('indexed coral')],{home,id})
  const before=await fs.stat(file)
  await packed(f,[user('outside')],{home,cwd:f.other})
  assert.deepEqual((await f.history.list()).sessions.map(s=>s.title),['default'])
  assert.deepEqual((await f.app.search({query:'alternate'})).hits,[])
  select(f,'~/.chosen')
  const result=await f.history.list()
  assert.deepEqual(result.issues,[])
  assert.deepEqual(result.sessions.map(s=>s.title),['alternate'])
  assert.equal(result.sessions[0].filePath,'')
  const {hits}=await f.app.search({query:'coral'})
  assert.deepEqual(hits.map(h=>h.evidence.role),['assistant'])
  assert.equal(hits[0].readOnly,true)
  assert.deepEqual((await f.app.search({query:'default'})).hits,[])
  assert.deepEqual((await f.app.search({query:'outside'})).hits,[])
  assert.equal((await fs.stat(file)).mtimeMs,before.mtimeMs)
  const pending=f.app.search({query:'coral'})
  select(f,'')
  assert.equal((await pending).kind,'unavailable')
  assert.deepEqual((await f.app.search({query:'coral'})).hits,[])
  assert.deepEqual((await f.history.list()).sessions.map(s=>s.title),['default'])
})

test('choosing a missing or linked source reports a problem without falling back',async t=>{
  const f=await setup(t), id=randomUUID()
  await f.write(id,[meta(id,f.root),user('fallback')])
  const chosen=join(f.home,'selection')
  select(f,chosen)
  for(const prepare of [async()=>{},()=>fs.mkdir(chosen)]) {
    await prepare()
    const result=await f.history.list()
    assert.deepEqual(result.sessions,[])
    assert.match(result.issues[0].message,/selected Codex folder/)
    assert.equal((await f.app.search({query:'fallback'})).truncated.candidates,true)
  }
  await fs.symlink(join(f.chosen,'sessions'),join(chosen,'sessions'))
  assert.match((await f.history.list()).issues[0].message,/link/)
  const alias=chosen+'-alias'
  await fs.symlink(f.chosen,alias)
  select(f,alias)
  assert.match((await f.history.list()).issues[0].message,/link/)
  assert.deepEqual((await f.app.search({query:'fallback'})).hits,[])
})

test('corrupt and truncated streams warn without publishing partial speech, plain file wins over packed twin',async t=>{
  const f=await setup(t), id=randomUUID()
  await f.write(id,[meta(id,f.root),user('newer')])
  await packed(f,[user('older')],{id})
  const broken=await packed(f,[user('do not publish')])
  await fs.truncate(broken,(await fs.stat(broken)).size-4)
  await fs.writeFile(join(f.dir,filename(randomUUID())+'.zst'),'invalid')
  select(f,f.chosen)
  const result=await f.history.list()
  assert.deepEqual(result.sessions.map(s=>s.title),['newer'])
  assert.match(result.issues[0].message,/could not be read/)
  const found=await f.app.search({query:'publish'})
  assert.deepEqual(found.hits,[])
  assert.equal(found.truncated.candidates,true)
})

test('small compressed files cannot bypass the expanded byte budget',async t=>{
  const f=await setup(t)
  const file=await packed(f,[user('sensitive'),...Array(17).fill(' '.repeat(1024*1024))])
  assert.ok((await fs.stat(file)).size<65536)
  select(f,f.chosen)
  const result=await f.history.list()
  assert.deepEqual(result.sessions,[])
  assert.match(result.issues[0].message,/part of the Codex history/)
})

test('switching while the old source is being read discards its response',async t=>{
  const gate=Promise.withResolvers(), entered=Promise.withResolvers()
  const io={...fs,async open(file,...args){
    const fd=await fs.open(file,...args)
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...args){
      entered.resolve();await gate.promise;return fd.read(...args)
    }}
  }}
  const f=await setup(t,{io}), id=randomUUID()
  await f.write(id,[meta(id,f.root),user('old content')])
  const first=f.history.list()
  await entered.promise
  select(f,join(f.home,'new-home'))
  gate.resolve()
  assert.deepEqual((await first).sessions,[])
  assert.match((await f.history.list()).issues[0].message,/selected Codex folder/)
})

test('the real settings RPC switches the list and search together, persists the choice and resets without importing',async t=>{
  const { openRepoStore }=await import('../core/repo/store.mjs')
  const { assemble }=await import('../core/rpc/assemble.mjs')
  const f=await setup(t), stateDir=join(f.home,'state')
  await fs.mkdir(stateDir)
  const db=openRepoStore(join(stateDir,'repo.sqlite'))
  db.addRepo({id:'fixture',path:f.root,displayName:'Notes',badgeColor:'blue',addedAt:1,settings:{kind:'folder'}})
  db.close()
  const env={HOME:f.home,MURCOTT_TERMINALS:'echo'}
  const methods=new Map()
  const start=()=>assemble({method:(name,fn)=>methods.set(name,fn),stream(){},standIn(){},empty(){}},{env,stateDir})
  const selected='~/.codex-chatgpt'
  const sources=join(f.home,'.codex-chatgpt')
  const id=randomUUID()
  await packed(f,[user('alternate'),answer('indexed shell')],{home:sources,id})
  await f.write(id,[meta(id,f.root),user('untouched')])
  const titles=async()=> (await methods.get('aiVault.listSessions')()).sessions.map(s=>s.title)
  const hits=async query=> (await methods.get('aiVault.searchSessions')({query})).hits.map(h=>h.title)
  const change=value=>methods.get('settings.update')({aiVaultCodexHome:value}).settings.aiVaultCodexHome
  let app=await start()
  try {
    assert.deepEqual(await titles(),['untouched'])
    assert.deepEqual(await hits('shell'),[])
    for(const value of ['relative','~/../../outside','/nul\0',42]) assert.throws(()=>change(value))
    assert.equal(change(selected),selected)
    assert.deepEqual(await titles(),['alternate'])
    assert.deepEqual(await hits('shell'),['alternate'])
    assert.deepEqual(await hits('untouched'),[])
    assert.equal(methods.get('settings.get')().settings.codexSessionSourceHome,undefined)
    assert.equal(env.CODEX_HOME,undefined)
    await app.close()
    app=await start()
    assert.deepEqual(await titles(),['alternate'])
    assert.deepEqual(await hits('shell'),['alternate'])
    assert.equal(change(''),'')
    assert.deepEqual(await titles(),['untouched'])
    assert.deepEqual(await hits('shell'),[])
    assert.deepEqual(await fs.readdir(f.dir),[filename(id)])
    assert.deepEqual(await fs.readdir(sources),['sessions'])
  } finally {await app.close()}
})
