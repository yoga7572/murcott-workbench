import { STUCK } from './patience.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { fixture,stream,spec } from './n3-fixture.mjs'

test('live and replay share current N2 rights, not historical ACL or former blind-review visibility',{timeout:STUCK},async t=>{
  const f=await fixture(t);await f.seed();await f.dev('d','j','A');await f.deliver('d','A')
  const A=f.token('A'), endpoint=f.base+'/stream'
  const post=(seat,c)=>f.api('POST',f.base+'/events',{task:'T',...c},seat)
  await post(A,{id:'candidate',kind:'candidate',rev:1,gen:1,job:'j',seat:'A',cand:'x',ref:'d',text:'commit fixture'})
  const session=await stream(f.socket,A,endpoint+'?after=0')
  const seen=await session.through('candidate');const cursor=seen.at(-1).seq
  session.stop();await session.closed
  await f.put('denyMe','say',{scope:'main',text:'OLD_PRIVATE_PHRASE'})
  const review=(id,seat,line,job)=>f.put(id,'dispatch',{rev:1,gen:1,role:'review',seat,line,job,target:'x'})
  await review('rb','B','review-B','jb');await f.deliver('rb','B')
  const B=f.token('B'), tuple={rev:1,gen:1,seat:'B',job:'jb',cand:'x'}
  await post(B,{id:'peer-counter',kind:'counter',...tuple,ref:'rb',text:'PEER_PRIVATE counter'})
  await post(B,{id:'peer-question',kind:'ask',ref:'rb',text:'PEER_PRIVATE question'})
  await post(B,{id:'peer-chat',kind:'reply',ref:'rb',text:'PEER_PRIVATE chat'})
  await post(B,{id:'peer-done',kind:'receipt',...tuple,work:'DONE',text:'PEER_PRIVATE receipt'})
  assert.ok((await f.api('GET',f.base+'/search?q=PEER_PRIVATE',undefined,A)).hits.length>=4)
  // Disconnected A is now a blind reviewer; old dev credential is still otherwise live.
  await review('ra','A','review-A','ja')
  await f.put('denied','ungrant',{ref:'denyMe',grantee:'A'})
  const replay=await stream(f.socket,A,endpoint+'?after=0',cursor)
  await f.put('fence','say',{scope:'main',text:'visible fence'})
  const frames=await replay.through('fence'), dump=JSON.stringify(frames)
  assert.ok(frames.every((x,i)=>x.seq>cursor && (!i || frames[i-1].seq<x.seq)))
  assert.ok(!/PEER_PRIVATE|OLD_PRIVATE_PHRASE/.test(dump))
  for(const id of ['peer-counter','peer-question','peer-chat','peer-done','denyMe'])
    await assert.rejects(f.api('GET',f.base+'/events/'+id,undefined,A),/404/)
  for(const term of ['PEER_PRIVATE','OLD_PRIVATE_PHRASE'])
    assert.deepEqual((await f.api('GET',f.base+'/search?q='+term,undefined,A)).hits,[])
  const sum=await f.api('GET',f.base+'/tasks/T',undefined,A)
  assert.ok(!/PEER_PRIVATE|OLD_PRIVATE_PHRASE/.test(JSON.stringify(sum)))
  await f.deliver('ra','A');const RA=f.token('A')
  const pkt=await f.api('GET',f.base+'/packet',undefined,RA)
  assert.ok(!/PEER_PRIVATE|OLD_PRIVATE_PHRASE/.test(pkt.text))
  // New B chat is also hidden on the already-open stream.
  await f.put('mentionB','say',{scope:'main',text:'follow-up'})
  await f.deliver('mentionB','B',spec('mentionB'))
  await post(f.token('B'),{id:'latepeer',kind:'reply',ref:'mentionB',text:'NEW_PRIVATE'})
  await f.put('fence2','say',{scope:'main',text:'second fence'})
  assert.ok(!JSON.stringify(await replay.through('fence2')).includes('NEW_PRIVATE'))
  const closed=replay.closed
  await f.dev('d-new','j-new','A',2)
  await closed
  await assert.rejects(stream(f.socket,A,endpoint+'?after='+cursor),/403/)
  await f.put('r2','rule',{prev:1,rev:2,void:['ja'],ref:'r',text:'void assignment'})
  await assert.rejects(stream(f.socket,RA,endpoint+'?after='+cursor),/403/)
})

test('discussion grant removal blocks reconnect, denied while body is in flight cannot append',{timeout:STUCK},async t=>{
  const f=await fixture(t);await f.seed();await f.deliver('source','Z',spec('source'))
  const token=f.token('Z')
  const old=await stream(f.socket,token,f.base+'/stream');await old.through('source')
  old.stop();await old.closed
  const finished=new Promise((yes,no)=>{
    const r=http.request({socketPath:f.socket,path:f.base+'/events',method:'POST',agent:false,
      headers:{Authorization:'Bearer '+token}},res=>{res.resume();yes(res.statusCode)})
    r.on('error',no);r.write('{"id":"slow",')
    f.put('remove','ungrant',{ref:'source',grantee:'Z'}).then(()=>{
      r.end('"kind":"reply","task":"T","ref":"source","text":"no"}')
    },no)
  })
  assert.equal(await finished,403)
  await assert.rejects(stream(f.socket,token,f.base+'/stream?after=1'),/403/)
  await assert.rejects(f.api('GET',f.base+'/events/slow'),/404/)
})
test('no identity on any route, injected integrations get only server-bound authority',{timeout:STUCK},async t=>{
  let received
  const f=await fixture(t,{adapters:{seats:x=>{received=x;return ['synthetic']}}})
  await f.seed();await f.deliver('source','Z',spec('source'))
  const req=(method,path)=>new Promise((yes,no)=>{
    const r=http.request({method,path,socketPath:f.socket,agent:false},res=>{
      res.resume();assert.equal(res.headers['x-murcott-protocol'],'1');yes(res.statusCode)
    });r.on('error',no);r.end()
  })
  for(const [verb,path] of [['GET','/v1/projects'],['POST',f.base+'/events'],['GET',f.base+'/stream'],
    ['POST','/v1/dispatches/source/deliver'],['GET','/v1/seats']]) assert.equal(await req(verb,path),401)
  await assert.rejects(f.api('GET','/v1/seats',undefined,f.token('Z')),/403/);assert.equal(received,undefined)
  assert.deepEqual((await f.api('GET','/v1/seats')).result,['synthetic'])
  assert.deepEqual(received.identity,{actor:'owner',role:'owner',project:'p'})
  assert.ok(!JSON.stringify(received).includes(f.owner))
})
