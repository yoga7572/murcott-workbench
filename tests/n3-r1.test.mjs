import { STUCK } from './patience.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, ok, spec, stream } from './n3-fixture.mjs'

const meta=({total,shown,truncated})=>({total,shown,truncated})
const expected=(total,shown=total)=>({total,shown,truncated:total>shown})
const query=(base,word,task)=>base+'/search?q='+encodeURIComponent(word)+(task?'&scope='+task:'')
const post=(f,token,c)=>f.api('POST',f.base+'/events',{task:'T',...c},token)
const get=(f,id,token)=>f.api('GET',f.base+'/events/'+id,undefined,token)

test('R29: real socket and CLI count visible matches before the cap, within and across tasks',{timeout:STUCK},async t=>{
  const f=await fixture(t);await f.seed();await f.dev();await f.deliver('d','dev')
  const token=f.token('dev'), term='核对', flag='--only=其中'
  for(let i=0;i<102;i++) await f.put('probe'+i,'say',{scope:'main',text:term+' '+flag+' '+i})
  for(let i=0;i<3;i++) await f.put('other'+i,'say',{scope:'main',text:term+' '+flag+' '+i},'Other')
  await f.put('hide','ungrant',{ref:'probe101',grantee:'dev'})
  const result=word=>f.api('GET',query(f.base,word))
  const owner=await result(term)
  assert.deepEqual(meta(owner),expected(105,100))
  assert.deepEqual(owner.hits.slice(0,4).map(h=>h.id),['other2','other1','other0','probe101'])
  assert.ok(owner.hits.every((h,i)=>!i || owner.hits[i-1].seq>h.seq))
  assert.deepEqual(meta(await f.api('GET',query(f.base,term,'T'))),expected(102,100))
  assert.deepEqual(meta(await f.api('GET',query(f.base,term,'Other'))),expected(3))
  assert.deepEqual(meta(await result('no-such-fragment')),expected(0))
  assert.deepEqual(meta(await result(flag)),expected(105,100))
  const cli=JSON.parse(await ok(f.cmd('dev',['search',flag])))
  assert.deepEqual(meta(cli),expected(101,100))
  assert.equal(cli.hits[0].id,'probe100')
  assert.ok(cli.hits.every(x=>x.task==='T' && x.id!=='probe101'))
  await assert.rejects(f.api('GET',query(f.base,term,'Other'),undefined,token),/403/)
  await assert.rejects(get(f,'probe101',token),/404/)
  await assert.rejects(get(f,'probe-not-local',token),/404/)
  await f.deliver('source','talk',spec('source'))
  assert.deepEqual(meta(await f.api('GET',query(f.base,term),undefined,f.token('talk'))),expected(0))
})

test('dispatch say is attributed; reply and short discussion stay anchored and distinct',{timeout:STUCK},async t=>{
  const f=await fixture(t);await f.seed();await f.dev();await f.deliver('d','dev')
  const token=f.token('dev'), speech=JSON.parse(await ok(f.cmd('dev',['say','并行状态'])))
  const reply=JSON.parse(await ok(f.cmd('dev',['reply','d','回答派单'])))
  const v=(await get(f,speech.id)).event
  assert.deepEqual(v.command,{task:'T',id:speech.id,kind:'say',scope:'main',text:'并行状态'})
  assert.deepEqual(v.assignment,{project:'p',task:'T',line:'build',job:'j',seat:'dev'})
  assert.equal(v.actor,'dev')
  assert.equal((await get(f,reply.id)).event.command.kind,'reply')
  assert.equal((await get(f,reply.id)).event.command.ref,'d')
  const hits=(await f.api('GET',query(f.base,'并行状态'))).hits
  assert.deepEqual(hits.map(x=>[x.id,x.kind,x.job]),[[speech.id,'say','j']])
  const duplicate=await post(f,token,v.command);assert.equal(duplicate.inserted,false)
  const session=await stream(f.socket,token,f.base+'/stream?after='+(v.seq-1))
  try { assert.deepEqual((await session.through(speech.id))[0].assignment,v.assignment) }
  finally {session.stop();await session.closed}
  await assert.rejects(post(f,token,{id:'fake',kind:'say',scope:'main',text:'no',job:'someone-else'}),/403/)
  await assert.rejects(post(f,token,{id:'fake-actor',kind:'say',scope:'main',text:'no',actor:'owner'}),/403/)
  await f.deliver('source','discussion',spec('source'))
  const z=f.token('discussion')
  const cli=JSON.parse(await ok(f.cmd('discussion',['say','定向回复'])))
  assert.equal((await get(f,cli.id)).event.command.kind,'reply')
  assert.equal((await get(f,cli.id)).event.command.ref,'source')
  await assert.rejects(post(f,z,{id:'raw-talk',kind:'say',scope:'main',text:'no'}),/403/)
  await assert.rejects(post(f,z,{id:'raw-reply',kind:'reply',ref:'d',text:'no'}),/403/)
  await f.restart()
  assert.deepEqual((await get(f,speech.id)).event.assignment,v.assignment)
  await f.dev('replacement','j2','dev',2)
  await assert.rejects(post(f,token,{id:'expired',kind:'say',scope:'main',text:'no'}),/403/)
  await f.deliver('replacement','dev')
  await assert.rejects(post(f,f.token('dev'),v.command),/409/)
  assert.equal((await get(f,speech.id)).event.assignment.job,'j')
  assert.equal((await get(f,speech.id)).event.obsolete,true)
})

test('N4 seam via authenticated socket and CLI: exact ID, visible anchor, no discussion or event fallback',{timeout:STUCK},async t=>{
  const calls=[]
  const f=await fixture(t,{adapters:{
    sourceGet:x=>{
      calls.push(x)
      if(x.id==='bad') return {id:'substitute',ref:x.anchor.ref}
      if(x.id!=='origin') return null
      return {id:'origin',ref:x.anchor.ref,text:'原件 --check=✓'}
    },
    sourceSearch:x=>{
      calls.push(x);assert.equal(x.limit,100)
      const item=i=>({id:'origin-'+i,ref:x.anchor.ref,text:'原件 --check=✓'})
      if(x.query==='malformed') return {total:1,hits:[{...item(0),ref:'different'}]}
      return {total:101,hits:Array.from({length:100},(_,i)=>item(i))}
    }
  }})
  await f.seed();await f.dev();await f.deliver('d','dev')
  await f.deliver('source','guest',spec('source'))
  const token=f.token('dev'), guest=f.token('guest'), source=f.base+'/originals'
  const bound='?scope=T&ref=source', at=(id)=>source+'/'+id+bound
  const raw=await f.api('GET',at('origin'),undefined,token)
  assert.deepEqual(raw.original,{id:'origin',ref:'source',text:'原件 --check=✓'})
  assert.deepEqual(calls[0],{identity:{project:'p',task:'T',actor:'dev',role:'seat'},
    anchor:{task:'T',ref:'source'},assignment:{job:'j',ref:'d'},id:'origin'})
  assert.ok(!JSON.stringify(calls[0]).includes(token))
  const c=JSON.parse(await ok(f.cmd('dev',['original','origin','source'])))
  assert.equal(c.original.text,raw.original.text)
  const s=JSON.parse(await ok(f.cmd('dev',['original-search','source','--check=✓'])))
  assert.equal(calls.at(-1).query,'--check=✓')
  assert.deepEqual(meta(s),expected(101,100));assert.equal(s.hits.length,100)
  await assert.rejects(f.api('GET',source+bound+'&q=malformed',undefined,token),/502/)
  await assert.rejects(f.api('GET',at('bad'),undefined,token),/502/)
  await assert.rejects(f.api('GET',at('source'),undefined,token),/404/) // event exists, original does not
  await assert.rejects(get(f,'origin',token),/404/) // original exists, event does not
  const n=calls.length
  await assert.rejects(f.api('GET',at('origin'),undefined,guest),/403/)
  await assert.rejects(f.api('GET',source+bound,undefined,guest),/403/)
  await assert.rejects(f.api('GET',source+'/origin?scope=Other&ref=source',undefined,token),/403/)
  await assert.rejects(f.api('GET','/v1/projects/other/originals/origin'+bound,undefined,token),/403/)
  await assert.rejects(f.api('GET',at('origin')+'&actor=owner',undefined,token),/400/)
  await assert.rejects(f.api('GET',at('origin')+'&ref=privateChat',undefined,token),/400/)
  await assert.rejects(f.api('GET',at('origin'),undefined,'X'.repeat(43)),/401/)
  await f.put('denied','ungrant',{ref:'source',grantee:'dev'})
  await assert.rejects(f.api('GET',at('origin'),undefined,token),/404/)
  assert.equal(calls.length,n)
  const no=await fixture(t);await no.seed()
  await assert.rejects(no.api('GET',no.base+'/originals/origin'+bound),/501/)
  await assert.rejects(no.api('GET',no.base+'/originals'+bound),/501/)
})

test('delayed original result is rechecked against current ACL before leaving socket',{timeout:STUCK},async t=>{
  let inFlight,ack
  const started=new Promise(resolve=>{inFlight=resolve})
  const f=await fixture(t,{adapters:{sourceGet:x=>new Promise(resolve=>{
    ack=()=>resolve({id:x.id,ref:x.anchor.ref,text:'must not escape'})
    inFlight()
  })}})
  await f.seed();await f.dev();await f.deliver('d','dev')
  const pending=f.api('GET',f.base+'/originals/origin?scope=T&ref=source',undefined,f.token('dev'))
  const denied=assert.rejects(pending,/404/)
  await started
  await f.put('denied','ungrant',{ref:'source',grantee:'dev'})
  ack();await denied
})
