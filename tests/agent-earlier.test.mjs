import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openEarlier } from '../core/agent/earlier.mjs'

async function setup(t, extra = {}) {
  const tmp = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'earlier-')))
  t.after(() => fs.rm(tmp, { recursive: true, force: true }))
  const config = join(tmp, 'config'), root = join(tmp, 'a-b'), colliding = join(tmp, 'a/b')
  await Promise.all([root, colliding].map(p => fs.mkdir(p, {recursive:true})))
  const dir = join(config,'projects',root.replace(/[^a-zA-Z0-9]/g,'-'))
  await fs.mkdir(dir, {recursive:true})
  const places = [{ id: 'w', root }], held = new Set()
  const app = openEarlier({ places: () => places, held: () => held, env: {CLAUDE_CONFIG_DIR:config, HOME:join(tmp,'unused')}, ...extra })
  t.after(() => app.close())
  const file = id => join(dir, id + '.jsonl')
  const write = (id,...rows) => fs.writeFile(file(id), rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n')+'\n')
  const user = (v={}) => ({ type:'user', cwd:root, entrypoint:'cli', message:{content:'First question'}, ...v })
  return { app, config, dir, root, colliding, places, held, file, write, user, tmp }
}
test('membership requires a registered cwd and a human question', async t => {
  const f=await setup(t), id=randomUUID(), other=randomUUID(), active=randomUUID()
  await f.write(id, f.user(), 'invalid', {type:'custom-title',customTitle:'Named'})
  await f.write(other,f.user({cwd:f.colliding}))
  await f.write(active,f.user()); f.held.add(active)
  for(const row of [f.user({entrypoint:'sdk-cli'}),f.user({entrypoint:'sdk-ts'}),f.user({isSidechain:true}),
    f.user({isMeta:true}),f.user({message:{content:[{type:'tool_result',content:'x'}]}}),{type:'summary',summary:'only'}]) await f.write(randomUUID(),row)
  await f.write('not-a-uuid',f.user())
  const {sessions,issues} = await f.app.list()
  assert.deepEqual(issues,[]); assert.equal(sessions.length,1)
  assert.equal(sessions[0].sessionId,id);assert.equal(sessions[0].title,'Named');assert.equal(sessions[0].titleKind,'named')
  assert.equal(sessions[0].cwd,f.root);assert.equal(sessions[0].messageCount,0);assert.equal(sessions[0].previewMessages[0].text,'First question')
  assert.equal(sessions[0].resumeCommand,'claude --resume '+id)
  assert.deepEqual((await f.app.list({scopePaths:[f.colliding]})).sessions,[])
  assert.deepEqual((await f.app.list({scopePaths:[],scopeOnly:true})).sessions,[])
})
test('simultaneous scans share reads, reuse stable metadata, invalidate a changed file',async t=>{
  let reads=0, folders=0
  const f=await setup(t,{io:{...fs,open(...args){reads++;return fs.open(...args)},readdir(...args){folders++;return fs.readdir(...args)}}})
  const id=randomUUID()
  await f.write(id,f.user())
  const [a,b]=await Promise.all([f.app.list(),f.app.list()])
  assert.deepEqual(a.sessions,b.sessions);assert.equal(reads,1);assert.equal(folders,1)
  await f.app.list(); assert.equal(reads,1)
  await f.write(id,f.user(),{type:'custom-title',customTitle:'Different'})
  assert.equal((await f.app.list()).sessions[0].title,'Different'); assert.equal(reads,2)
})
test('tail names and an alias of the registered directory survive a bounded scan',async t=>{
  const f=await setup(t), alias=join(f.tmp,'alias'), id=randomUUID()
  await fs.symlink(f.root,alias)
  await f.write(id,f.user({cwd:alias}),JSON.stringify({type:'noise',data:'x'.repeat(400000)}),{type:'custom-title',customTitle:'Final name'})
  const [row]=(await f.app.list({scopePaths:[alias]})).sessions
  assert.equal(row.title,'Final name');assert.ok(row.cwdAliases.includes(alias));assert.equal(row.cwd,f.root)
})
test('unreadable directories report a scoped issue; linked transcripts are never opened', async t=>{
  const f=await setup(t), id=randomUUID(), external=join(f.tmp,'outside.jsonl')
  await fs.writeFile(external,JSON.stringify(f.user()))
  await fs.symlink(external,f.file(id)); assert.deepEqual((await f.app.list()).sessions,[])
  await fs.rename(f.dir,f.dir+'-saved'); await fs.writeFile(f.dir,'not a directory')
  const {issues}=await f.app.list();assert.equal(issues[0].agent,'claude');assert.equal(issues[0].path,f.dir)
})
test('exact whole-file counters deduplicate provider messages; never publish partial totals',async t=>{
  const f=await setup(t), id=randomUUID()
  const answer={type:'assistant',message:{role:'assistant',id:'m1',usage:{input_tokens:3,output_tokens:7,cache_creation_input_tokens:4,cache_read_input_tokens:2}}}
  await f.write(id,f.user(),answer,answer)
  const row=async()=> (await f.app.list()).sessions[0]
  assert.equal((await row()).totalTokens,16);assert.equal((await row()).messageCount,2)
  await f.write(id,f.user(),answer,{type:'assistant',message:{role:'assistant',id:'m2'}})
  assert.equal((await row()).totalTokens,0);assert.equal((await row()).messageCount,3)
  await f.write(id,f.user(),answer,JSON.stringify({type:'noise',data:'x'.repeat(400000)}),answer)
  assert.equal((await row()).messageCount,0);assert.equal((await row()).totalTokens,0)
  assert.equal((await row()).previewMessages[0].text,'First question')
})
test('a multi-megabyte pasted image keeps the actual opening question without counting unseen rows',async t=>{
  const sizes=[]
  const f=await setup(t,{io:{...fs,async open(...args){const fd=await fs.open(...args);return {stat:()=>fd.stat(),close:()=>fd.close(),read(...args){sizes.push(args[2]);return fd.read(...args)}}}}})
  const id=randomUUID(), content=[{type:'text',text:'Look "here" [Image #1]'},{type:'image',source:{type:'base64',media_type:'image/png',data:'A'.repeat(3*1024*1024)}}]
  await f.write(id,f.user({sessionId:id,message:{content}}),{type:'custom-title',customTitle:'Renamed after upload'})
  const [row]=(await f.app.list()).sessions
  assert.equal(row?.title,'Renamed after upload');assert.equal(row.previewMessages[0].text,'Look "here"')
  assert.equal(row.messageCount,1);assert.equal(row.totalTokens,0)
  const read=()=>sizes.splice(0).reduce((a,b)=>a+b,0)
  assert.ok(read()>3*1024*1024)
  // The question is not read again when the conversation goes on.
  await fs.appendFile(f.file(id),JSON.stringify({type:'ai-title',aiTitle:'Found by the CLI',sessionId:id})+'\n')
  assert.equal((await f.app.list()).sessions[0].previewMessages[0].text,'Look "here"');assert.ok(read()<=64*1024)
  await f.write(id,f.user({entrypoint:'sdk-cli',sessionId:id,message:{content}}))
  assert.deepEqual((await f.app.list()).sessions,[])
})
for(const operation of ['remove','truncate']) test('file '+operation+' during a scan does not publish stale evidence',async t=>{
  let target=null
  const f=await setup(t,{io:{...fs,async open(path,...args){
    const fd=await fs.open(path,...args)
    if(path!==target) return fd
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...args){
      const out=await fd.read(...args);if(operation==='remove') await fs.unlink(path);else await fs.truncate(path);return out
    }}
  }}})
  const id=randomUUID(), other=randomUUID();target=f.file(id);await f.write(id,f.user());await f.write(other,f.user())
  assert.deepEqual((await f.app.list()).sessions.map(s=>s.sessionId),[other])
})
test('host shutdown while a read is pending cancels the scan and closes its descriptor',async t=>{
  const gate=Promise.withResolvers(), entered=Promise.withResolvers();let closed=0
  const f=await setup(t,{io:{...fs,async open(...args){
    const fd=await fs.open(...args)
    return {stat:()=>fd.stat(),async close(){closed++;await fd.close()},async read(...args){entered.resolve();await gate.promise;return fd.read(...args)}}
  }}})
  await f.write(randomUUID(),f.user());const result=f.app.list();await entered.promise
  f.app.close();gate.resolve();await assert.rejects(result,/scan was cancelled/);assert.equal(closed,1)
})
test('a removed workspace disappears even when an older scan is about to finish',async t=>{
  const gate=Promise.withResolvers(),entered=Promise.withResolvers()
  const f=await setup(t,{io:{...fs,async readdir(...args){entered.resolve();await gate.promise;return fs.readdir(...args)}}})
  await f.write(randomUUID(),f.user());const result=f.app.list();await entered.promise
  f.places.length=0;gate.resolve();assert.deepEqual((await result).sessions,[])
})
test('assembled list stamps the paired host and All with no scope paths still lists registered folders',async t=>{
  const f=await setup(t), id=randomUUID()
  await f.write(id,f.user());const {assemble}=await import('../core/rpc/assemble.mjs')
  const {openRepoStore}=await import('../core/repo/store.mjs'), state=join(f.tmp,'state')
  await fs.mkdir(state);const db=openRepoStore(join(state,'repo.sqlite'))
  db.addRepo({id:'p',path:f.root,displayName:'Project',badgeColor:'blue',addedAt:1,settings:{kind:'folder'}});db.close()
  const methods=new Map(), host={method(k,fn){methods.set(k,fn)},stream(){},standIn(){},empty(){}}
  const whole=await assemble(host,{stateDir:state,env:{HOME:f.tmp,CLAUDE_CONFIG_DIR:f.config}})
  t.after(()=>whole.close())
  const listed=await methods.get('aiVault.listSessions')({scopePaths:[],executionHostId:'runtime:paired'})
  assert.equal(listed.sessions.length,1);assert.equal(listed.sessions[0].executionHostId,'runtime:paired')
  assert.equal(listed.sessions[0].sessionId,id)
  assert.deepEqual(await methods.get('aiVault.resolveSessionTitles')(),{titles:[]})
  assert.ok(whole.capabilities.includes('aiVault.v1'));assert.ok(!whole.capabilities.includes('agent-session.host-authority.v1'))
  await methods.get('repo.rm')({repo:'p'})
  assert.deepEqual((await methods.get('aiVault.listSessions')({})).sessions,[])
})
test('a registered directory gone or replaced by a plain file reports an issue, never a row',async t=>{
  const f=await setup(t),id=randomUUID()
  await f.write(id,f.user()); await fs.rename(f.root,f.root+'-moved')
  for (const missing of [true,false]) {
    if (!missing) await fs.writeFile(f.root,'not a directory')
    const result=await f.app.list({scopePaths:[f.root]})
    assert.deepEqual(result.sessions,[]);assert.ok(result.issues.some(i=>i.kind==='scope'&&i.path===f.root))
  }
})
test('an SDK marker in a cut opening row cannot be forgotten when a plain user row appears in the tail',async t=>{
  const f=await setup(t),id=randomUUID()
  const huge={type:'image',source:{type:'base64',data:'A'.repeat(300000)}}
  await f.write(id,f.user({entrypoint:'sdk-cli',message:{content:[{type:'text',text:'Program request'},huge]}}),
    {type:'user',cwd:f.root,message:{content:'Program follow-up'}})
  assert.deepEqual((await f.app.list()).sessions,[])
})
test('a conversation whose CLI went into other folders stays with the one it was begun in',async t=>{
  const f=await setup(t),id=randomUUID(),sub=join(f.root,'sub');await fs.mkdir(sub)
  await f.write(id,f.user(),f.user({cwd:sub,message:{content:'Next'}}),f.user({cwd:join(f.root,'gone'),message:{content:'Last'}}))
  const [row]=(await f.app.list()).sessions
  assert.equal(row.cwd,f.root);assert.ok(!row.cwdAliases.includes(sub))
  await f.write(id,f.user({cwd:f.colliding}),f.user());assert.deepEqual((await f.app.list()).sessions,[])
})
test('a long first message is read as the CLI writes it, with folder and origin after the text',async t=>{
  const f=await setup(t),id=randomUUID()
  const row={type:'user',isSidechain:false,message:{role:'user',content:[{type:'image',source:{type:'base64',data:'A'.repeat(900000)}},{type:'text',text:'About this [Image #1]'}]},entrypoint:'cli',cwd:f.root,sessionId:id}
  await f.write(id,{type:'mode',mode:'normal',sessionId:id},row,{type:'noise',data:'x'.repeat(200000)},{type:'ai-title',aiTitle:'Its name',sessionId:id})
  const [seen]=(await f.app.list()).sessions
  assert.equal(seen.title,'Its name');assert.equal(seen.titleKind,'named');assert.equal(seen.previewMessages[0].text,'About this')
})
test('a conversation begun with a command goes by the command, or by what was asked after it',async t=>{
  const f=await setup(t),a=randomUUID(),b=randomUUID(),c=randomUUID()
  const command=(name,args='')=>f.user({message:{content:`<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`}})
  await f.write(a,command('review','the last change'))
  await f.write(b,command('model'),f.user({message:{content:'<local-command-stdout>Set</local-command-stdout>'}}),f.user({message:{content:'Then this'}}))
  await f.write(c,f.user({message:{content:'<pasted_content id="1">A log</pasted_content>'}}))
  const titles=new Map((await f.app.list()).sessions.map(s=>[s.sessionId,s.title]))
  assert.deepEqual([a,b,c].map(id=>titles.get(id)),['/review the last change','Then this','A log'])
})
