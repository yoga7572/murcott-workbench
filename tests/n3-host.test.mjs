import { STUCK } from './patience.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync,statSync,existsSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { startHost } from '../core/host.mjs'
import { fixture,child,daemon,cli,ORIG,RULE,spec,ok,stream } from './n3-fixture.mjs'

test('AC-9 explicit recipient, actual byte count, duplicate delivery and discussion lifetime',{timeout:STUCK},async t=>{
  const f=await fixture(t);await f.seed()
  const ref='mention', body='@甲 请核对 café 🍇'
  await f.put(ref,'say',{scope:'main',text:body})
  const send=()=>f.deliver(ref,'seat-A',spec(ref))
  const [a,b]=await Promise.all([send(),send()])
  assert.deepEqual([a.repeated,b.repeated].sort(),[false,true])
  assert.deepEqual([...f.calls.keys()],['seat-A'])
  const [one]=f.calls.get('seat-A');assert.equal(f.calls.get('seat-A').length,1)
  for(const other of ['seat-B','seat-C']) assert.equal(f.calls.get(other)?.length??0,0)
  assert.ok(one.bytes.toString().includes(body));assert.ok(one.bytes.length>one.bytes.toString().length)
  assert.equal(a.bytes,one.bytes.length)
  const sum=await f.api('GET',f.base+'/tasks/T');assert.equal(sum.task.wakes[0].bytes,a.bytes)
  const seat=f.token('seat-A')
  assert.deepEqual((await f.api('GET',f.base+'/search?q=preload',undefined,seat)).hits,[])
  assert.match(await ok(f.cmd('seat-A',['say','收到啦'])),/"inserted":true/)
  assert.match(await ok(f.cmd('seat-A',['reply',ref,'已核对'])),/"inserted":true/)
  assert.match(await ok(f.cmd('seat-A',['ask','谁裁决？'])),/"inserted":true/)
  const queues=await f.api('GET',f.base+'/queues')
  assert.ok(queues.decision.some(q=>q.actor==='seat-A' && q.text==='谁裁决？'))
  const bad={id:'wrong',task:'T',kind:'ask',ref:'source',text:'no'}
  await assert.rejects(f.api('POST',f.base+'/events',bad,seat),/403/)
  await assert.rejects(f.api('POST',f.base+'/events',{...bad,kind:'rule'},seat),/403/)
  f.tick(300000);await assert.rejects(f.api('GET',f.base+'/packet',undefined,seat),/403/)
})

test('AC-11 task packet from visible originals, N2 scope, CLI HEAD, direct questions and receipt',{timeout:STUCK},async t=>{
  const f=await fixture(t);await f.seed();await f.dev()
  await f.deliver('d','dev');const seat=f.token('dev')
  const packet=await ok(f.cmd('dev',['packet']))
  const bytes=readFileSync(join(f.data,'projects','p','packets','d.md'))
  assert.equal(packet,bytes.toString());assert.deepEqual(bytes,f.calls.get('dev')[0].bytes)
  assert.ok(packet.includes(ORIG));assert.ok(packet.includes(RULE))
  assert.ok(!packet.includes('Do not preload'));assert.ok(packet.indexOf(ORIG)<packet.indexOf(RULE))
  const titles=['Owner\'s original words','Current ruling','Requirements and acceptance criteria','Your role, checkout and base',
    'Candidate, open counterexamples and questions','Required checks','Dispatcher\'s opinion (open to challenge)','How to read more']
  assert.deepEqual([...packet.matchAll(/^## (.+)$/gm)].map(m=>m[1]),titles)
  assert.ok(packet.indexOf('我猜不用看源码')>packet.indexOf('## Dispatcher\'s opinion (open to challenge)'))
  assert.equal(JSON.parse(await ok(f.cmd('dev',['get','source']))).event.command.text,ORIG)
  assert.equal(JSON.parse(await ok(f.cmd('dev',['search','Keep these']))).hits[0].id,'source')
  await ok(f.cmd('dev',['ask','请本人澄清 R18']))
  assert.ok((await f.api('GET',f.base+'/queues')).decision.some(x=>x.text==='请本人澄清 R18'))
  const git=(...args)=>promisify(execFile)('git',args,{cwd:f.home,env:{...f.env,
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}})
  await git('init','--quiet');await git('-c','user.name=fixture','-c','user.email=fixture@invalid',
    '-c','commit.gpgsign=false','commit','--allow-empty','-qm','fixture')
  const head=(await git('rev-parse','HEAD')).stdout.trim()
  await ok(f.cmd('dev',['candidate','合成提交'],undefined,f.home))
  await ok(f.cmd('dev',['counter','测试边界']))
  await ok(f.cmd('dev',['receipt','--done'],'node --test: synthetic output\n',f.home))
  const task=(await f.api('GET',f.base+'/tasks/T')).task
  assert.equal(task.candidate,head);assert.equal(task.report.text,'node --test: synthetic output\n')
  assert.equal(task.work,'DONE');assert.equal(task.verdict,'UNDECIDED')
  await assert.rejects(f.api('GET',f.base+'/packet',undefined,seat),/403/)
  await assert.rejects(f.api('POST',f.base+'/events',{id:'late',kind:'ask',task:'T',ref:'d',text:'late'},seat),/403/)
})

test('AC-17 concurrent cross-job, cross-project, forgery, repair after restart, expiry after re-dispatch',{timeout:STUCK},async t=>{
  const f=await fixture(t);await f.seed();await f.dev();await f.deliver('d','dev')
  await f.put('d2','dispatch',{job:'j2',seat:'bob',line:'other',rev:1,gen:1,role:'dev'})
  const seat=f.token('dev'), sent={id:'c1',task:'T',kind:'candidate',rev:1,gen:1,job:'j',seat:'dev',cand:'x',ref:'d',text:'evidence'}
  const cases=[[f.base,{...sent,id:'cross',job:'j2'}],[f.base,{...sent,id:'fake',actor:'owner'}],
    [f.base,{...sent,id:'fakeSeat',seat:'bob'}],[f.base,{...sent,id:'task',task:'else'}],
    ['/v1/projects/other',sent]]
  const bad=await Promise.allSettled(cases.map(([path,c])=>f.api('POST',path+'/events',c,seat)))
  assert.ok(bad.every(x=>x.status==='rejected' && /403/.test(x.reason.message)))
  const post=()=>f.api('POST',f.base+'/events',sent,seat)
  const both=await Promise.all([post(),post()]);assert.deepEqual(both.map(x=>x.inserted).sort(),[false,true])
  const own=f.owner;await f.restart()
  assert.notEqual(f.owner,own);await assert.rejects(f.api('GET',f.base+'/tasks',undefined,own),/401/)
  assert.equal((await f.api('GET',f.base+'/events/c1',undefined,seat)).event.assignment.job,'j')
  await f.dev('new','j3','dev',2)
  await assert.rejects(post(),/403/)
  await assert.rejects(f.api('GET',f.base+'/events/source',undefined,seat),/403/)
  const {anomalies}=await f.api('GET',f.base+'/queues')
  assert.ok(anomalies.length>=cases.length+1);assert.ok(anomalies.every(x=>x.actor==='dev' && x.task==='T'))
  assert.ok(!JSON.stringify(anomalies).includes(seat))
})

test('single lease across processes, private socket, no anonymous/default launch, guarded unconnected adapters',{timeout:STUCK},async t=>{
  const f=await fixture(t)
  assert.equal(statSync(f.socket).mode & 0o777,0o600)
  assert.equal(statSync(join(f.data,'host','owner-p.token')).mode & 0o777,0o600)
  const other=await child(daemon,['serve',f.data],f.env);assert.notEqual(other.code,0);assert.match(other.err,/locked/)
  await assert.rejects(startHost({root:f.data}),/locked/)
  const off=await child(cli,['get','x'],{...f.env,MURCOTT_PROJECT:'p',MURCOTT_TOKEN:'X'.repeat(43),
    MURCOTT_SOCKET:join(f.home,'absent.sock')})
  assert.notEqual(off.code,0);assert.match(off.err,/must start/);assert.ok(!existsSync(join(f.home,'absent.sock')))
  const missing=await child(cli,['packet'],f.env);assert.notEqual(missing.code,0)
  await assert.rejects(f.api('GET','/v1/seats',undefined,'X'.repeat(43)),/401/)
  for(const [verb,path] of [['GET','/v1/seats'],['GET','/v1/terminals/s1/tail'],
    ['POST',f.base+'/pending'],['POST','/v1/pending/x/sign'],['POST','/v1/devices/pair'],
    ['DELETE','/v1/devices/x'],['POST','/v1/push/subscribe'],['GET','/v1/usage?project=p']])
    await assert.rejects(f.api(verb,path),/501/)
})

test('unknown handoff is not accepted or re-sent; missing adapter cannot report delivery',{timeout:STUCK},async t=>{
  let count=0
  const f=await fixture(t,{adapters:{deliver:x=>{count++;return x.bytes.length-1}}})
  await f.seed();await f.dev()
  await assert.rejects(f.deliver('d','dev'),/502/);await f.restart()
  await assert.rejects(f.deliver('d','dev'),/409/);assert.equal(count,1)
  assert.deepEqual((await f.api('GET',f.base+'/tasks/T')).task.wakes.map(x=>[x.status,x.bytes]),[['unknown',null]])
  const g=await fixture(t,{adapters:{deliver:null}});await g.seed();await g.dev()
  await assert.rejects(g.deliver('d','dev'),/501/)
  assert.deepEqual((await g.api('GET',g.base+'/tasks/T')).task.wakes,[])
})

test('two independent live lines can submit concurrently; BLOCKED also expires and never passes',{timeout:STUCK},async t=>{
  const f=await fixture(t);await f.seed();await f.dev()
  await f.put('other-d','dispatch',{job:'j2',seat:'bob',line:'build2',rev:1,gen:1,role:'dev'})
  await Promise.all([f.deliver('d','dev'),f.deliver('other-d','bob')])
  const jobs=[['dev','j','d'],['bob','j2','other-d']]
  const post=(seat,c)=>f.api('POST',f.base+'/events',{task:'T',...c},f.token(seat))
  const tuples=jobs.map(([seat,job])=>({rev:1,gen:1,seat,job,cand:'c-'+seat}))
  await Promise.all(jobs.map(([seat,,ref],i)=>post(seat,{id:'e-'+seat,kind:'candidate',...tuples[i],ref,text:'test'})))
  await Promise.all(jobs.map(([seat],i)=>post(seat,{id:'r-'+seat,kind:'receipt',...tuples[i],work:i?'DONE':'BLOCKED',text:'fixture output'})))
  const {task}=await f.api('GET',f.base+'/tasks/T')
  assert.deepEqual(task.lines.map(l=>[l.job,l.work,l.verdict]),[['j','BLOCKED','UNDECIDED'],['j2','DONE','UNDECIDED']])
  for(const [seat] of jobs) await assert.rejects(f.api('GET',f.base+'/packet',undefined,f.token(seat)),/403/)
})

test('pending destination ACK is neither delivered nor permission to wake twice',{timeout:STUCK},async t=>{
  let started,confirm,n
  const seen=new Promise(r=>{started=r})
  const f=await fixture(t,{adapters:{deliver:x=>{
    n=x.bytes.length;started()
    return new Promise(r=>{confirm=r})
  }}})
  await f.seed();await f.dev()
  const ongoing=f.deliver('d','dev');await seen
  const before=(await f.api('GET',f.base+'/tasks/T')).task.wakes[0]
  assert.equal(before.status,'sending');assert.equal(before.bytes,null)
  await assert.rejects(f.deliver('d','dev'),/409/)
  confirm(n);assert.equal((await ongoing).bytes,n)
  assert.equal((await f.deliver('d','dev')).repeated,true)
})
test('only the requirement that repeats an acceptance head is left out of the packet',async t=>{
  const f=await fixture(t);await f.seed();await f.dev()
  const packet={...spec(),requirements:['Keep the old links','Fix the entry','Log each visit'],
    acceptance:['Fix the entry\nin all four places','Nothing else changes']}
  await f.deliver('d','dev',packet)
  const text=f.calls.get('dev')[0].bytes.toString()
  assert.equal(text.split('## Requirements and acceptance criteria\n')[1].split('\n\n## Your role')[0],
    ['Keep the old links','Log each visit','Fix the entry\nin all four places','Nothing else changes'].join('\n'))
})
