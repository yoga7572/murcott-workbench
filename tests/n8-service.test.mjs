import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { generateKeyPairSync,sign } from 'node:crypto'
import { init } from '../core/ledger.mjs'
import { signingDigest } from '../core/ledger-auth.mjs'
import { service } from '../core/plugins/service.mjs'
import { DatabaseSync } from 'node:sqlite'
import { pluginEngine,dispatchReview } from '../core/plugins/n3.mjs'

const identity={project:'p',role:'owner',actor:'owner'}
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve}}
function fixture(t,opts={}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'n8-s-'))),dir=join(root,'ledger'),stateDir=join(root,'state')
  init(dir,'p','owner');mkdirSync(stateDir,{mode:0o700})
  let tm=1000,s
  const calls=[],pick=()=>({kind:'dispatch-review',seat:'reviewer',line:'review'})
  const result=n=>({rounds:1,units:2,outcome:'done',evidence:'check-'+n})
  const options={project:'p',identity,ledgerDir:dir,stateDir,clock:()=>tm,usageKnown:()=>true,
    plan:opts.plan??pick,start:{'dispatch-review':x=>{calls.push(x);return opts.start?opts.start(x):result(calls.length)}}}
  s=service(options)
  const restart=async()=>{await s.close();s=service(options)}
  t.after(async()=>{try{await s.close()}finally{rmSync(root,{recursive:true,force:true})}})
  const put=(c,actor='owner')=>s.api.append(dir,actor,{task:'T',...c})
  const view=()=>s.api.show(dir,'T','owner')
  const report=()=>s.report(identity,'m')
  // Disposable test identity, never the owner's key or a signer available to production.
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  function signed(c){
    c={task:'T',...c}
    return {...c,sig:{device:'d',value:sign(null,signingDigest('p','owner','owner',c,'d'),privateKey).toString('base64url')}}
  }
  if(!opts.unsigned)put(signed({id:'device',kind:'device',op:'add',deviceId:'d',publicKey:publicKey.export({format:'jwk'}).x}))
  put({id:'src',kind:'say',scope:'main',text:'Only the fixture.'})
  const confirm=opts.unsigned?x=>x:signed
  put(confirm({id:'rule1',kind:'rule',ref:'src',rev:1,prev:0,void:[],text:'Test rule.'}))
  const grant=x=>put(confirm({id:'m',kind:'mandate',ref:'src',trigger:'candidate',actions:['dispatch-review'],
    seats:['reviewer'],lines:['build','review'],maxSeconds:300,maxRounds:3,maxUnits:99,stop:'failures=2',expiresAt:600000,...x}))
  const revoke=()=>put(confirm({id:'v',kind:'revoke',ref:'m'}))
  const send=(n=1,kind='candidate')=>{
    const job='j'+n,ref='d'+n,seat='builder'
    put({id:ref,kind:'dispatch',job,seat,gen:n,line:'build',rev:1,role:'dev'})
    const b={project:'p',task:'T',line:'build',job,seat},base={task:'T',rev:1,gen:n,job,seat,cand:'c'+n}
    const command={...base,id:'e'+n,kind:'candidate',ref,text:'fixture'}
    const write=c=>s.api.appendAssigned(dir,seat,b,c)
    write(command)
    if(kind!=='candidate')write({...base,id:'end'+n,kind:'receipt',work:kind,text:'fixture'})
    return ()=>write(command)
  }
  return {put,send,grant,revoke,report,view,options,restart,calls,dir,stateDir,root,
    get s(){return s},tick:n=>{tm+=n}}
}

test('AC-23: signed v5 triggers real review dispatch linked to mandate; three Core rounds, stop',async t=>{
  const starts=[]
  const f2=fixture(t,{plan:b=>({kind:'dispatch-review',seat:'reviewer',line:'rev'+b.candidate})})
  f2.options.start['dispatch-review']=dispatchReview({read:f2.view,append:(_p,c)=>f2.put(c),
    handOff:x=>{starts.push(x);return {rounds:1,units:2,outcome:'done',evidence:x.ref}}})
  f2.grant({lines:['build','revc1','revc2','revc3','revc4']})
  for(let n=1;n<=4;n++){f2.send(n);await f2.s.drain()}
  assert.equal(starts.length,3)
  assert.deepEqual(starts.map(x=>[x.mandate,x.origin,x.caps.rounds]),[['m','automatic',3],['m','automatic',2],['m','automatic',1]])
  const a=f2.report();assert.equal(a.reason,'ROUNDS');assert.equal(a.rounds,3);assert.equal(a.knownUnits,6)
  for(const r of a.runs){
    const d=f2.view().history.find(x=>x.command.id===r.evidence)?.command
    assert.deepEqual([d.kind,d.role,d.target,d.seat],['dispatch','review',r.candidate,'reviewer'])
  }
})
test('revoke DURING plugin wait: no start, no later notification, duplicate/restart no replay',async t=>{
  const entered=deferred(),release=deferred()
  const f=fixture(t,{plan:async()=>{entered.resolve();await release.promise;return {kind:'dispatch-review',line:'review',seat:'reviewer'}}})
  f.grant();const again=f.send();await entered.promise
  assert.equal(again().inserted,false);f.revoke()
  assert.equal(f.report().reason,'REVOKED')
  release.resolve();await f.s.drain();f.send(2);await f.s.drain()
  await f.restart()
  assert.equal(f.report().runs.length,1);assert.equal(f.report().runs[0].status,'not-started')
  assert.equal(f.calls.length,0)
})
test('expiry is exclusive; pending plan does not launch at deadline',async t=>{
  const entered=deferred(),release=deferred()
  const f=fixture(t,{plan:async()=>{entered.resolve();await release.promise;return {kind:'dispatch-review',line:'review',seat:'reviewer'}}})
  f.grant({expiresAt:1005});f.send();await entered.promise;f.tick(5);release.resolve();await f.s.drain()
  assert.equal(f.report().reason,'EXPIRED');assert.equal(f.calls.length,0)
})
test('two fresh notices while first action in flight share last round; no start on restart',async t=>{
  const entered=deferred(),release=deferred()
  const f=fixture(t,{start:()=>{entered.resolve();return release.promise}})
  f.grant({maxRounds:1});const dup=f.send();await entered.promise;assert.equal(dup().inserted,false)
  f.send(2);assert.equal(f.calls.length,1)
  release.resolve({rounds:1,units:2,outcome:'done',evidence:'measured'});await f.s.drain()
  assert.equal(f.calls.length,1);assert.equal(f.report().reason,'ROUNDS')
  await f.restart();assert.equal(f.report().runs.length,2);assert.equal(f.calls.length,1)
})
test('pre-mandate history not replayed; DONE receipt only; missing or different owner denied',async t=>{
  const f=fixture(t);f.send(1,'DONE');f.grant({trigger:'receipt'});f.send(2,'BLOCKED');f.send(3,'DONE');await f.s.drain()
  assert.deepEqual(f.calls.map(x=>x.event),['end3'])
  for(const i of [null,{...identity,project:'q'},{...identity,role:'seat'},{...identity,actor:'other'}])
    assert.throws(()=>f.s.report(i,'m'))
})
test('unsigned and unsupported stop text confer no automatic authority',async t=>{
  const f=fixture(t,{unsigned:true});f.grant();f.send();await f.s.drain()
  assert.equal(f.calls.length,0);assert.throws(f.report,/NO_TRACKED/)
  const b=fixture(t);b.grant({stop:'guess what I meant'});b.send();await b.s.drain()
  assert.equal(b.report().reason,'POLICY');assert.equal(b.calls.length,0)
})
test('hard deny including disguised payload, wrong target, and attempted acceptance',async t=>{
  for(const p of [
    ...['judge','rule','mandate','grant','push','merge','publish','pay','shell','run-check'].map(kind=>({kind,line:'review',seat:'reviewer'})),
    {kind:'dispatch-review',line:'other',seat:'reviewer'},{kind:'dispatch-review',line:'review',seat:'other'},
    {kind:'dispatch-review',line:'review',seat:'reviewer',cmd:'judge'}
  ]){
    const f=fixture(t,{plan:()=>p});f.grant({stop:'failures=1'});f.send();await f.s.drain()
    assert.equal(f.report().runs[0].status,'scope-denied');assert.equal(f.report().reason,'FAILURES');assert.equal(f.calls.length,0)
  }
})
test('owner decision does not block independent notice, unmetered units remain unknown',async t=>{
  const f=fixture(t,{plan:b=>b.candidate==='c1'?{decision:'owner-required'}:{kind:'dispatch-review',line:'review',seat:'reviewer'},
    start:()=>({rounds:2,units:null,outcome:'done',evidence:'core-work'})})
  // usageKnown is captured at construction; replace via controlled restart BEFORE new grant.
  f.options.usageKnown=()=>false;await f.restart();f.grant();f.send();await f.s.drain();f.send(2);await f.s.drain()
  const a=f.report();assert.deepEqual(a.pendingOwner,['e1']);assert.equal(a.unmeteredActions,1)
  assert.equal(a.runs[1].units,null);assert.equal(a.rounds,2)
})
test('clock budget, unit budget and unconfirmed start never produce fabricated success',async t=>{
  const f=fixture(t,{start:()=>{throw Error('sensitive payload')}});f.grant();f.send();await f.s.drain()
  assert.equal(f.report().reason,'UNCERTAIN');assert.equal(f.report().unaccounted,true)
  assert.ok(!JSON.stringify(f.report()).includes('sensitive'))
  const a=fixture(t);a.grant({maxSeconds:1});a.tick(1000);a.send();await a.s.drain()
  assert.equal(a.report().reason,'TIME');assert.equal(a.calls.length,0)
  const b=fixture(t);b.grant({maxUnits:2});b.send();await b.s.drain();assert.equal(b.report().reason,'UNITS')
})

test('real N3 engine POST feeds bound v5 API; duplicate notification cannot run twice',async t=>{
  const f=fixture(t),db=new DatabaseSync(':memory:');t.after(()=>db.close())
  db.exec('CREATE TABLE assigned_speech(p,task,id,actor,digest,job,line,rev,gen);')
  const item={id:'p',dir:f.dir,owner:'owner',tasks:new Set(['T']),cache:new Map(),api:{}}
  const eng=pluginEngine({db,owners:new Map(),projects:new Map([['p',item]])},new Map([['p',f.s]]))
  f.grant()
  const base=['v1','projects','p','events'],q=new URLSearchParams()
  eng.route({k:'owner',p:'p',actor:'owner'},'POST',base,q,{id:'d1',task:'T',kind:'dispatch',job:'j1',line:'build',role:'dev',rev:1,gen:1,seat:'builder'})
  const credential={k:'job',p:'p',actor:'builder',task:'T',job:'j1',ref:'d1',seat:'builder'}
  const c={task:'T',kind:'candidate',id:'e1',ref:'d1',job:'j1',rev:1,gen:1,seat:'builder',cand:'c1',text:'local'}
  assert.equal(eng.route(credential,'POST',base,q,c).inserted,true)
  assert.equal(eng.route(credential,'POST',base,q,c).inserted,false)
  await f.s.drain();assert.equal(f.calls.length,1)
})
