import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openEarlier } from '../core/agent/earlier.mjs'
import { textCache } from '../core/agent/said.mjs'

async function fixture(t) {
  const base = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'said-')))
  t.after(() => fs.rm(base,{recursive:true,force:true}))
  const config = join(base,'config'), root = join(base,'folder')
  const folder = join(config,'projects',root.replace(/[^a-zA-Z0-9]/g,'-'))
  await fs.mkdir(folder,{recursive:true}); await fs.mkdir(root)
  const places = [{id:'r::'+root,root,repoId:'r',repoName:'Library'}], held = new Set()
  const earlier = openEarlier({places:()=>places, held:()=>held, env:{HOME:base,CLAUDE_CONFIG_DIR:config}})
  t.after(() => earlier.close())
  const file = id => join(folder,id+'.jsonl')
  const write = (id,rows) => fs.writeFile(file(id),rows.map(JSON.stringify).join('\n')+'\n')
  const turn = (id,type,content,extra={}) => ({parentUuid:null,isSidechain:false,promptId:'p',type,
    message:{role:type,...(type==='assistant'?{id:'reply'}:{}),content},uuid:randomUUID(),
    timestamp:'2026-10-01T00:00:00Z',userType:'external',entrypoint:'cli',cwd:root,sessionId:id,
    version:'2.1.358',gitBranch:'topic',...extra})
  const sources = async () => (await earlier.searchSources(null)).found
  return {base,config,root,folder,places,held,earlier,file,write,turn,sources}
}

test('queued Claude prompts supply the title, preview, count and searchable words once', async t => {
  const f = await fixture(t), id = randomUUID(), cache = textCache(), source = randomUUID()
  const queue = (prompt, extra = {}) => f.turn(id, 'attachment', undefined, {
    attachment: {type: 'queued_command', commandMode: 'prompt', origin: {kind: 'human'}, prompt, ...extra}
  })
  const prompt = [{type: 'text', text: 'keep the original'}, {type: 'image', text: 'hidden'},
    {type: 'text', text: 'a'.repeat(4100) + ' deferred choice'}]
  const queued = queue(prompt, {source_uuid: source})
  const second = queue('next question', {commandMode: undefined})
  await f.write(id, [queued, second, f.turn(id, 'user', prompt, {uuid: source})])
  const [session] = (await f.earlier.list()).sessions
  assert.equal(session.messageCount, 2)
  assert.equal(session.title, 'keep the original ' + 'a'.repeat(101) + '…')
  assert.deepEqual(session.previewMessages.map(m => m.text), [session.title, 'next question'])
  const read = async () => cache.read((await f.sources())[0])
  const before = await read()
  assert.deepEqual([...before.messages.keys()], ['u:' + source, 'u:' + second.uuid])
  const turn = before.messages.get('u:' + source)
  assert.equal(turn.role, 'user')
  assert.equal(turn.timestamp, new Date(queued.timestamp).toISOString())
  assert.equal(turn.parts[0].text, 'keep the original ' + prompt[2].text)
  const follow = queue('while running')
  await fs.appendFile(f.file(id), [follow, queued].map(JSON.stringify).join('\n') + '\n')
  const after = await read()
  assert.equal(after.messages.size, 3)
  assert.equal(after.messages.get('u:' + follow.uuid).parts[0].text, 'while running')
})

test('generated Claude rows cannot become the first question or user search evidence', async t => {
  const f = await fixture(t), id = randomUUID()
  const hidden = extra => f.turn(id, 'user', 'hidden', extra)
  const queued = extra => f.turn(id, 'attachment', undefined, {
    attachment: {type: 'queued_command', prompt: 'hidden', origin: {kind: 'human'}, ...extra}
  })
  const rows = [hidden({isCompactSummary: true}), hidden({isVisibleInTranscriptOnly: true}),
    hidden({isSynthetic: true}), hidden({origin: {kind: 'peer'}}), hidden({rowSource: 'harness'}),
    hidden({agentId: 'child'}), queued({isMeta: true}), queued({origin: {kind: 'task-notification'}}),
    queued({origin: undefined}), queued({commandMode: 'bash'}), queued({type: 'other'}),
    queued({prompt: [{type: 'tool_result', content: 'hidden'}, {type: 'text', text: 'hidden'}]}),
    {...queued({}), isMeta: true}, f.turn(id, 'user', '[Request interrupted by user]')]
  await f.write(id, rows)
  assert.deepEqual((await f.earlier.list()).sessions, [])
  const question = f.turn(id, 'user', 'original question')
  await fs.appendFile(f.file(id), JSON.stringify(question) + '\n')
  const [session] = (await f.earlier.list()).sessions
  assert.equal(session.title, 'original question')
  assert.equal(session.messageCount, 1)
  const {messages} = await textCache().read((await f.sources())[0])
  assert.deepEqual([...messages.keys()], ['u:' + question.uuid])
})

test('speech keeps full human text and assistant blocks, never artifacts or hidden sources',async t=>{
  const f=await fixture(t), id=randomUUID(), cache=textCache()
  const user=f.turn(id,'user',[{type:'image',source:{data:'A'.repeat(900000)}},{type:'text',text:'a'.repeat(4100)+' end'}])
  await f.write(id,[user,{type:'last-prompt',text:'secret'},{type:'queue-operation',content:'secret'},
    f.turn(id,'assistant',[{type:'thinking',thinking:'secret'}]), f.turn(id,'assistant',[{type:'tool_use',input:'secret'}]),
    f.turn(id,'assistant',[{type:'text',text:'first'}]), f.turn(id,'assistant',[{type:'text',text:'second'}]),
    f.turn(id,'user',[{type:'tool_result',content:'secret'}]),f.turn(id,'user','<local-command-stdout>secret'),
    f.turn(id,'user','<command-name>/check</command-name><command-args>this</command-args>')])
  for (const extra of [{entrypoint:'sdk-cli'},{isSidechain:true},{cwd:f.base}]) {
    const hidden=randomUUID(); await f.write(hidden,[f.turn(hidden,'user','secret',extra)])
  }
  f.held.add(id); assert.equal((await f.earlier.list()).sessions.length,0)
  const sources=await f.sources(); assert.equal(sources.length,1)
  const e=await cache.read(sources[0]), messages=[...e.messages.values()]
  assert.equal(messages.length,3); assert.equal(messages[0].parts[0].text,'a'.repeat(4100)+' end')
  assert.deepEqual(messages[1].parts.map(p=>p.text),['first','second'])
  assert.equal(messages[2].parts[0].text,'/check this')
})
test('warm reads reuse bytes, append reads just the suffix, shrink and inode replacement reread',async t=>{
  const f=await fixture(t), id=randomUUID(), cache=textCache()
  const read=async()=>cache.read((await f.sources())[0])
  await f.write(id,[f.turn(id,'user','first')]); await read()
  const first=cache.stats().bytesRead; await read(); assert.equal(cache.stats().bytesRead,first)
  const suffix=JSON.stringify(f.turn(id,'assistant','second'))+'\n'
  await fs.appendFile(f.file(id),suffix); assert.equal((await read()).messages.size,2)
  assert.equal(cache.stats().bytesRead-first,Buffer.byteLength(suffix))
  await f.write(id,[f.turn(id,'user','new')]); assert.equal((await read()).messages.size,1)
  await fs.rename(f.file(id),f.file(id)+'.old'); await f.write(id,[f.turn(id,'user','replacement')])
  assert.equal([...(await read()).messages.values()][0].parts[0].text,'replacement')
})
test('least recently used transcripts leave bounded memory',async t=>{
  const f=await fixture(t),cache=textCache({budget:2400})
  for(let i=0;i<5;i++){const id=randomUUID();await f.write(id,[f.turn(id,'user','x'.repeat(250))])}
  const files=await f.sources()
  for(const s of files){assert.equal((await cache.read(s)).messages.size,1);assert.ok(cache.stats().bytes<=2400)}
  assert.ok(cache.stats().files<5)
  const n=cache.stats().bytesRead;await cache.read(files.at(-1));assert.equal(cache.stats().bytesRead,n)
  await cache.read(files[0]);assert.ok(cache.stats().bytesRead>n)
})

async function service(t,f) {
  const {openSaid}=await import('../core/agent/said-host.mjs')
  const app=openSaid({places:()=>f.places,config:f.config})
  t.after(()=>app.close())
  return app
}
test('a running scan can be superseded or stopped without publishing withdrawn data',async t=>{
  const f=await fixture(t), id=randomUUID();await f.write(id,[f.turn(id,'user','ordinary')])
  const app=await service(t,f)
  const a=app.search({query:'old'}), b=app.search({query:'ordinary'})
  assert.deepEqual(await a,{kind:'unavailable',reason:'not-ready'})
  assert.equal((await b).hits[0].sessionId,id)
  const c=app.search({query:'ordinary'}); await app.close()
  assert.deepEqual(await c,{kind:'unavailable',reason:'disabled'})
  assert.equal(app.status().phase,'closed')
})

test('ranking, newest, named and scoped paging use stable session identities',async t=>{
  const f=await fixture(t), app=await service(t,f), ids=[randomUUID(),randomUUID(),randomUUID()]
  const [a,b,c]=ids
  await f.write(a,[f.turn(a,'user','start'),f.turn(a,'assistant','前面漢語 ＣＡＦÉ')])
  await f.write(b,[f.turn(b,'user','separate'),f.turn(b,'assistant','漢語')])
  await f.write(c,[f.turn(c,'user','漢語'),f.turn(c,'assistant','cafe')])
  for(const [n,id] of ids.entries())await fs.utimes(f.file(id),100+n,100+n)
  const r={query:'漢語 cafe',titles:false,namedSessions:[{agent:'claude',sessionId:b,fit:2}]}
  const hits=(await app.search(r)).hits
  assert.deepEqual(hits.map(h=>h.sessionId),ids)
  assert.equal(hits[0].evidence.role,'assistant');assert.match(hits[0].evidence.snippet,/漢語 ＣＡＦÉ/)
  assert.equal(hits[1].evidence,null);assert.equal(hits[2].evidence.role,'assistant')
  assert.deepEqual((await app.search({...r,filters:{sort:'newest'}})).hits.map(h=>h.sessionId),[c,b,a])
  await fs.utimes(f.file(a),100,100);await fs.utimes(f.file(c),100,100)
  const ordered=[a,c].sort()
  assert.deepEqual((await app.search({...r,filters:{sort:'newest'}})).hits.map(h=>h.sessionId),[b,...ordered])
  const first=await app.search({...r,limit:1})
  assert.equal(first.page.hasMore,true); const second=await app.search({...r,limit:1,cursor:first.page.cursor})
  assert.deepEqual(second.hits.map(h=>h.sessionId),[b])
  const last=await app.search({...r,limit:1,cursor:second.page.cursor})
  assert.deepEqual(last.page,{cursor:null,hasMore:false})
  const row=(await f.earlier.list()).sessions.find(s=>s.sessionId===a), h=hits[0]
  for(const k of ['agent','sessionId','title','cwd','branch','updatedAt','messageCount','resumeCommand']) assert.equal(h[k],row[k])
  assert.equal(h.source.filePath,row.filePath); assert.equal(h.source.presence,'present')
  for(const within of [{kind:'workspace',worktreeId:f.places[0].id},{kind:'project',projectKey:'repo:r'},{kind:'project',projectKey:'project:r'}])
    assert.deepEqual((await app.search({...r,within})).hits.map(h=>h.sessionId),ids)
  for(const within of [{kind:'workspace',worktreeId:f.root},{kind:'project',projectKey:'r'},{kind:'project',projectKey:'project:missing'}])
    assert.deepEqual(await app.search({...r,within}),{kind:'unavailable',reason:'scope-unknown'})
  assert.equal((await app.search({...r,filters:{scopePaths:[f.base]}})).hits.length,0)
  assert.equal((await app.search({...r,filters:{scopePaths:[f.root]}})).hits.length,3)
  assert.equal((await app.search({...r,filters:{agents:['claude','codex']}})).hits.length,3)
  for(const x of [{filters:{agents:['codex']}},{supportedAgents:['pi']}])
    assert.deepEqual(await app.search({...r,...x}),{kind:'unavailable',reason:'unsupported-agent'})
  await assert.rejects(app.search({...r,filters:{sort:'recent'}}),{code:'invalid_argument'})
  await assert.rejects(app.search({...r,within:{kind:'project',projectKey:'project:r'},filters:{scopePaths:[f.root]}}),{code:'invalid_argument'})
  assert.deepEqual(await app.search({...r,cursor:'bad'}),{kind:'malformed-cursor'})
})
test('a quoted phrase keeps its first source when either side repeats it', async t => {
  const f = await fixture(t), app = await service(t, f), id = randomUUID()
  const first = f.turn(id, 'attachment', undefined, {attachment: {
    type: 'queued_command', origin: {kind: 'human'}, prompt: 'leave this for later'
  }})
  await f.write(id, [first, f.turn(id, 'assistant', 'You said leave this for later. Try the smaller option.')])
  const find = async query => (await app.search({query, titles: false})).hits[0].evidence
  assert.equal((await find('"leave this for later"')).role, 'user')
  assert.equal((await find('leave this for later')).role, 'assistant')
  const repeat = f.turn(id, 'user', 'About the smaller option, leave this for later', {
    timestamp: '2026-10-01T00:01:00Z'
  })
  await fs.appendFile(f.file(id), JSON.stringify(repeat) + '\n')
  assert.equal((await find('repo:library "leave this for later"')).timestamp, new Date(first.timestamp).toISOString())
  assert.equal((await find("'smaller option'")).role, 'assistant')
  assert.equal((await find('smaller option')).role, 'user')
})
test('quoted phrases, operators, title words, folded graphemes and since retain their meaning',async t=>{
  const f=await fixture(t), app=await service(t,f), id=randomUUID()
  await f.write(id,[f.turn(id,'user','Start'),{type:'ai-title',aiTitle:'Email news'},
    f.turn(id,'assistant','x'.repeat(130)+' 👩‍💻  e\u0301\nＣＡＦÉ 天空'),{type:'custom-title',customTitle:'Email weekly'}])
  await fs.utimes(f.file(id),100,100)
  const q=async query=>(await app.search({query})).hits
  const result=await q('repo:"library" path:folder "É café"')
  assert.equal(result.length,1);assert.ok(result[0].evidence.snippet.includes('👩‍💻 e\u0301 ＣＡＦÉ'))
  assert.equal((await q('repo:nope 天空')).length,0);assert.equal((await q('path:absent 天空')).length,0)
  assert.equal((await q('repo:Library path:folder'))[0].evidence,null)
  assert.equal((await q('ai')).length,0);assert.equal((await q('Email week'))[0].evidence,null)
  assert.equal((await app.search({query:'Email',titles:false})).hits.length,0)
  assert.equal((await app.search({query:'天空',filters:{since:'1970-01-01T00:01:40Z'}})).hits.length,1)
  assert.equal((await app.search({query:'天空',filters:{since:'1970-01-01T00:01:40.0000001Z'}})).hits.length,0)
  await assert.rejects(app.search({query:'天空',filters:{since:'2026-02-30T00:00:00Z'}}),{code:'invalid_argument'})
})

test('assembled RPC and saved desktop policy agree; disable drops memory and blocks in-flight replies',async t=>{
  const f=await fixture(t), id=randomUUID()
  await f.write(id,[f.turn(id,'user','search my words')])
  const state=join(f.base,'state');await fs.mkdir(state)
  const {openRepoStore}=await import('../core/repo/store.mjs'), db=openRepoStore(join(state,'repo.sqlite'))
  db.addRepo({id:'r',path:f.root,displayName:'Library',badgeColor:'blue',addedAt:1,settings:{kind:'folder'}});db.close()
  const {assemble}=await import('../core/rpc/assemble.mjs'), methods=new Map()
  const host={method(k,fn){methods.set(k,fn)},stream(){},standIn(){},empty(){}}
  const whole=await assemble(host,{stateDir:state,env:{HOME:f.base,CLAUDE_CONFIG_DIR:f.config}})
  t.after(()=>whole.close())
  const call=(k,p={})=>methods.get(k)(p)
  assert.deepEqual(call('settings.get').settings.aiVaultSearch,{enabled:true,historyDays:null})
  const before=call('aiVault.searchStatus')
  assert.equal(before.enabled,true);assert.equal(before.lastSweepCompletedAt,null);assert.deepEqual(before.supportedAgents,['claude','codex'])
  assert.equal(before.filesIndexed,0)
  const w={query:'my words',within:{kind:'project',projectKey:'project:r'}}
  const pending=call('aiVault.searchSessions',w);assert.equal(call('aiVault.searchStatus').phase,'indexing')
  const r=await pending;assert.deepEqual(r.hits.map(h=>h.sessionId),[id])
  const after=call('aiVault.searchStatus')
  assert.equal(after.phase,'current');assert.ok(Number.isFinite(after.lastSweepCompletedAt))
  assert.equal(after.filesIndexed,1);assert.equal(after.messagesIndexed,1);assert.equal(after.filesDue,0)
  const stale=call('aiVault.searchSessions',w)
  call('settings.update',{aiVaultSearch:{enabled:false,historyDays:null}})
  assert.deepEqual(await stale,{kind:'unavailable',reason:'disabled'})
  assert.equal(call('aiVault.searchStatus').enabled,false);assert.equal(call('aiVault.searchStatus').filesIndexed,0)
  assert.deepEqual(await call('aiVault.searchSessions',w),{kind:'unavailable',reason:'disabled'})
  call('settings.update',{aiVaultSearch:{enabled:true,historyDays:1}})
  await fs.utimes(f.file(id),100,100)
  assert.deepEqual((await call('aiVault.searchSessions',w)).hits,[])
  call('settings.update',{aiVaultSearch:{enabled:true,historyDays:null}})
  assert.equal((await call('aiVault.searchSessions',w)).hits.length,1)
  await call('repo.rm',{repo:'r'})
  assert.deepEqual(await call('aiVault.searchSessions',w),{kind:'unavailable',reason:'scope-unknown'})
})

test('a project withdrawn while the worker is reading returns scope-unknown, not evidence',async t=>{
  const f=await fixture(t), app=await service(t,f), id=randomUUID()
  await f.write(id,[f.turn(id,'user','private')])
  const request=app.search({query:'private',within:{kind:'project',projectKey:'project:r'}})
  f.places.splice(0)
  assert.deepEqual(await request,{kind:'unavailable',reason:'scope-unknown'})
  assert.deepEqual((await app.search({query:'private'})).hits,[])
})
test('a fully written last object without a newline remains visible and is not duplicated by append',async t=>{
  const f=await fixture(t), app=await service(t,f), id=randomUUID()
  const first=JSON.stringify(f.turn(id,'user','first')), second=JSON.stringify(f.turn(id,'assistant','tail'))
  await fs.writeFile(f.file(id),first+'\n'+second)
  let r=await app.search({query:'tail'});assert.equal(r.hits.length,1);assert.equal(r.truncated.freshness,false)
  await fs.appendFile(f.file(id),'\n'+JSON.stringify(f.turn(id,'assistant','more'))+'\n')
  r=await app.search({query:'"tail more"'})
  assert.equal(r.hits[0].evidence.snippet,'tail more');assert.equal(r.hits[0].messageCount,2)
})
test('escaped ownership fields in a bookkeeping row in the middle cannot hide a sidechain',async t=>{
  const f=await fixture(t), app=await service(t,f), id=randomUUID()
  const pad=JSON.stringify({type:'api-request-blob',blob:'A'.repeat(160000)})
  await fs.writeFile(f.file(id),[JSON.stringify(f.turn(id,'user','private')),pad,
    '{"type":"queue-operation","isSidecha\\u0069n":true}',pad,
    JSON.stringify({type:'ai-title',aiTitle:'closed'})].join('\n')+'\n')
  assert.deepEqual((await app.search({query:'private'})).hits,[])
})
test('UTF-8 and combined characters survive a byte boundary and a partly written character',async t=>{
  const f=await fixture(t),app=await service(t,f),id=randomUUID()
  const first=JSON.stringify(f.turn(id,'user','start'))+'\n'
  const a=f.turn(id,'assistant','MARK'), template=JSON.stringify(a)
  const count=65535-Buffer.byteLength(first+template.split('MARK')[0])
  a.message.content='x'.repeat(count)+'龍🐏e\u0301'
  const bytes=Buffer.from(first+JSON.stringify(a)+'\n')
  assert.equal(bytes.indexOf(Buffer.from('龍')),65535)
  await fs.writeFile(f.file(id),bytes.subarray(0,65536))
  const incomplete=await app.search({query:'龍'})
  assert.equal(incomplete.hits.length,0);assert.equal(incomplete.truncated.freshness,true)
  await fs.appendFile(f.file(id),bytes.subarray(65536))
  const r=await app.search({query:'龍🐏e'})
  assert.ok(r.hits[0].evidence.snippet.includes('龍🐏e\u0301'));assert.equal(r.truncated.freshness,false)
})
test('a cursor detects a changed file and refuses reuse for a different query',async t=>{
  const f=await fixture(t),app=await service(t,f),ids=[randomUUID(),randomUUID()]
  for(const id of ids) await f.write(id,[f.turn(id,'user','甲乙')])
  const query={query:'甲',limit:1},cursor=(await app.search(query)).page.cursor
  assert.ok(cursor)
  assert.deepEqual(await app.search({query:'乙',limit:1,cursor}),{kind:'malformed-cursor'})
  await fs.appendFile(f.file(ids[0]),JSON.stringify(f.turn(ids[0],'assistant','new'))+'\n')
  const r=await app.search({...query,cursor})
  assert.equal(r.kind,'stale-cursor');assert.notEqual(r.generation,r.expectedGeneration)
})
test('one character, punctuation, quotes, blanks and an oversized query do not widen matches',async t=>{
  const f=await fixture(t),app=await service(t,f),id=randomUUID()
  await f.write(id,[f.turn(id,'user','prefix .*[a] "open 一')])
  for(const q of ['.*[a]','"open','一']) assert.equal((await app.search({query:q})).hits[0].sessionId,id)
  for(const q of [' ','""','[z]','x'.repeat(20000)]) {
    const r=await app.search({query:q});assert.deepEqual(r.hits,[]);assert.equal(r.truncated.query,q.length>8192)
  }
})
test('one hundred scoped misses are a complete empty page',async t=>{
  const f=await fixture(t),app=await service(t,f)
  for(let i=0;i<100;i++){const id=randomUUID();await f.write(id,[f.turn(id,'user','ordinary')])}
  const r=await app.search({query:'absent'});assert.deepEqual(r.hits,[])
  assert.deepEqual(r.page,{cursor:null,hasMore:false})
  assert.deepEqual(r.truncated,{candidates:false,snippets:0,query:false,freshness:false})
  assert.equal(app.status().filesIndexed,100)
})

async function sizedFile(f,id,size) {
  const fd=await fs.open(f.file(id),'w')
  try {
    const head=JSON.stringify(f.turn(id,'user',[{type:'image',source:{data:'A'.repeat(320000)}},{type:'text',text:'opening'}]))+'\n'
    await fd.writeFile(head); let used=Buffer.byteLength(head), seq=0
    const book=JSON.stringify({type:'api-request-blob',sessionId:id,blob:'A'.repeat(48000)})+'\n'
    const overhead=Buffer.byteLength(JSON.stringify({type:'cost-state',pad:''})+'\n')
    while(used+1100000<size) {
      const group=[]
      for(let i=0;i<20;i++) {
        group.push(book)
        const text='合約 cold café '+('A'.repeat(48)), m='m'+seq++
        group.push(JSON.stringify(f.turn(id,'user',text))+'\n',
          JSON.stringify({...f.turn(id,'assistant',''),message:{role:'assistant',id:m,content:[{type:'text',text:'search term'}]}})+'\n',
          JSON.stringify({type:'queue-operation',content:text,sessionId:id})+'\n')
      }
      const chunk=group.join(''); await fd.writeFile(chunk);used+=Buffer.byteLength(chunk)
    }
    const tail=JSON.stringify({type:'cost-state',pad:'A'.repeat(size-used-overhead)})+'\n'
    await fd.writeFile(tail)
  } finally {await fd.close()}
  assert.equal((await fs.stat(f.file(id))).size,size)
}
test('what a CLI adds during a 154 MB scan is found by the next one, and does not fail this one',async t=>{
  const f=await fixture(t),id=randomUUID()
  await sizedFile(f,id,154000000)
  const source=(await f.sources())[0], suffix=JSON.stringify(f.turn(id,'user','arrived during scan'))+'\n'
  let changed=false
  const cache=textCache({io:{...fs,async open(...args){
    const fd=await fs.open(...args)
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...a){
      const result=await fd.read(...a)
      if(!changed && a[3]>=77000000){changed=true;await fs.appendFile(f.file(id),suffix)}
      return result
    }}
  }}})
  const before=await cache.read(source), read=cache.stats().bytesRead
  assert.equal(changed,true)
  assert.equal([...before.messages.values()].some(m=>m.parts[0].text==='arrived during scan'),false)
  const e=await cache.read((await f.sources())[0])
  assert.equal([...e.messages.values()].at(-1).parts[0].text,'arrived during scan')
  assert.equal(e.pending,false)
  assert.ok(cache.stats().bytesRead-read < 1000000, 'only what was added is read')
})

test('a search answers while the CLIs of other conversations go on writing',async t=>{
  const f=await fixture(t), ids=[randomUUID(),randomUUID()]
  for(const id of ids) await sizedFile(f,id,3000000)
  const app=await service(t,f)
  let writing=true, added=0
  const writer=(async()=>{while(writing){for(const id of ids){await fs.appendFile(f.file(id),JSON.stringify(f.turn(id,'user','more '+added++))+'\n')}await new Promise(r=>setImmediate(r))}})()
  try {
    for(let i=0;i<8;i++){const r=await app.search({query:'合約 cold'});assert.equal(r.kind,'results');assert.equal(r.hits.length,2)
      assert.ok(r.hits.every(h=>Number.isFinite(Date.parse(h.updatedAt))),'a large conversation has a time too')}
  } finally {writing=false;await writer}
  assert.ok(added>16)
})

if (process.env.MUR_SAID_BENCH === '1') test('300 MB local cold and warm searches with and without the worker',async t=>{
  const f=await fixture(t), sizes=[154000000,...Array(12).fill(11000000),14000000]
  for(const size of sizes){const id=randomUUID();await sizedFile(f,id,size)}
  const {searchPass}=await import('../core/agent/said-query.mjs')
  const cache=textCache(), pages=new Map(),catalog={signature:'',generation:0}
  const app=await service(t,f)
  const run=async(label,fn)=>{
    let last=performance.now(),gap=0,peak=process.memoryUsage.rss()
    const sample=()=>{const now=performance.now();gap=Math.max(gap,now-last);last=now;peak=Math.max(peak,process.memoryUsage.rss())}
    const startRss=peak, timer=setInterval(sample,1),start=performance.now()
    try {
      const r=await fn();sample();const ms=performance.now()-start
      assert.equal(r.kind,'results');assert.equal(r.hits.length,14);assert.equal(r.truncated.freshness,false)
      console.log(JSON.stringify({label,totalBytes:sizes.reduce((a,b)=>a+b),files:sizes.length,ms:+ms.toFixed(2),
        maxTickGapMs:+gap.toFixed(2),startRSS:startRss,peakRSS:peak,endRSS:process.memoryUsage.rss()}))
    } finally {clearInterval(timer)}
  }
  for(const query of ['合約 cold','search term']) await run('worker '+query,()=>app.search({query}))
  await app.close()
  for(const query of ['合約 cold','search term']) await run('inline '+query,async()=> (await searchPass({
    req:{query},places:f.places,earlier:f.earlier,cache,pages,catalog,historyDays:null,stop(){},progress(){}
  })).result)
  console.log(JSON.stringify({inlineCache:cache.stats()}))
})

test('an incomplete growing row retains its bounded undecoded suffix instead of rereading the old bytes',async t=>{
  const f=await fixture(t), id=randomUUID(),cache=textCache()
  const first=JSON.stringify(f.turn(id,'user','first'))+'\n'
  const line=Buffer.from(JSON.stringify(f.turn(id,'assistant','x'.repeat(300000)+'龍'))+'\n')
  const cut=line.indexOf(Buffer.from('龍'))+1
  await fs.writeFile(f.file(id),Buffer.concat([Buffer.from(first),line.subarray(0,cut)]))
  const read=async()=>cache.read((await f.sources())[0])
  assert.equal((await read()).pending,true)
  const n=cache.stats().bytesRead
  await fs.appendFile(f.file(id),line.subarray(cut))
  const e=await read()
  assert.equal(e.pending,false);assert.equal(cache.stats().bytesRead-n,line.length-cut)
  assert.ok([...e.messages.values()].at(-1).parts[0].text.endsWith('龍'))
})

test('empty or unsearchably long text does not open private transcripts',async t=>{
  const f=await fixture(t), id=randomUUID(),app=await service(t,f)
  await f.write(id,[f.turn(id,'user','private')])
  for(const q of ['   ','""','x'.repeat(20000)]){
    const r=await app.search({query:q});assert.deepEqual(r.hits,[])
    assert.equal(r.truncated.query,q.length>8192)
    assert.equal(app.status().lastSweepCompletedAt,null)
    assert.equal(app.status().filesIndexed,0)
  }
})
test('revocation observed after discovery suppresses an in-flight project pass',async t=>{
  const f=await fixture(t), id=randomUUID()
  await f.write(id,[f.turn(id,'user','private')])
  const {openSaid}=await import('../core/agent/said-host.mjs')
  let reads=0
  const app=openSaid({config:f.config,places:()=>{
    // The first snapshot starts the worker; its discovery progress triggers the second.
    if(++reads===2) f.places.splice(0)
    return f.places
  }})
  t.after(()=>app.close())
  const r=await app.search({query:'private',within:{kind:'project',projectKey:'project:r'}})
  assert.ok(reads>=2);assert.deepEqual(r,{kind:'unavailable',reason:'scope-unknown'})
})
