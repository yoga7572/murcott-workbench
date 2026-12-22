import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { inputGate } from '../core/dispatch/input.mjs'
import assert from 'node:assert/strict'
import { chmodSync,mkdirSync,readFileSync,readlinkSync,statSync,unlinkSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createDispatch } from '../core/dispatch/dispatch.mjs'
import { claimWriter, inspectCandidate,prepareReview,prepareWriter } from '../core/dispatch/workspace.mjs'
import { fake,identity,lease,payload,route,savedRepo,temp } from './n7-fixture.mjs'

function setup(t,mode={},options={}) {
  const r=route(temp(t)),core=fake(mode)
  const deps={core,routes:[r],live:async()=>{},bindWriter(){},lease,...options}
  const d=createDispatch(deps),x=payload(r)
  return {r,core,d,x,deps,s:()=>d.settled(identity,r.ref,r.seat)}
}
test('five independent facts, short message, exact packet ACK, immutable replay barrier',async t=>{
  const {r,core,d,x,s,deps}=setup(t)
  const ack=d.deliver(x),p=d.status(identity,r.ref,r.seat).packet
  assert.deepEqual(readFileSync(p.path),x.bytes,'synchronous, exact, addressed bytes')
  assert.equal(await ack,x.bytes.length)
  const state=await s()
  assert.deepEqual([state.terminalCreated,state.cliStarted,state.delivered,state.turnEnded,state.turnOK,
    state.receipt,state.stage],[true,true,true,true,true,null,'回合结束未回执'])
  const [,send]=core.calls.find(([m])=>m==='terminal.send')
  assert.equal(send.if,'idle');assert.equal(send.force,false)
  assert.ok(send.text.includes(p.path));assert.ok(!send.text.includes('原话'))
  assert.doesNotMatch(JSON.stringify(state),/fixture-only/)
  assert.throws(()=>d.deliver(x));assert.throws(()=>createDispatch(deps).deliver(x))
  assert.equal(core.calls.filter(([m])=>m==='terminal.send').length,1)
})
for(const [name,mode,ended] of [
  ['ended error',{wait:{status:'error'}},true],['timeout',{wait:{reason:'timeout',ended:false}},false],
  ['old turn',{wait:{turn:4}},false],['skipped turn',{wait:{turn:6}},false],
  ['other terminal',{wait:{terminal:'t77'}},false],['output echo',{wait:{reason:'output'}},false],
  ['not started',{sent:{started:false}},false],['unknown start',{sent:{started:null}},false],
  ['approval',{wait:{status:'blocked'}},true]
])test(name+' is not normal completion or a receipt',async t=>{
  const {d,x,s}=setup(t,mode)
  await d.deliver(x)
  const v=await s();assert.ok(v.delivered);assert.equal(v.turnEnded,ended);assert.equal(v.turnOK,false)
  assert.equal(v.receipt,null);assert.equal(v.stage,'执行异常')
})
for(const [name,mode,gate] of [
  ['stale terminal name',{taken:true},lease],
  ['busy process',{get:{status:{state:'working'}}},lease],
  ['blocked on permission',{get:{status:{state:'blocked',kind:'permission'}}},lease],
  ['human draft',{},async()=>({exclusive:true,assertClear:()=>false,release(){}})],
  ['no binding',{},async()=>null],
  ['foreground shell',{get:{foreground:{name:'sh',argv:['/bin/sh'],cwd:'/tmp'},status:{state:'error'}}},lease],
  ['replaced terminal',{get:{created_ms:124}},lease]
])test(name+': do not send, force, reuse or kill',async t=>{
  const {d,x,core}=setup(t,mode,{lease:gate})
  await assert.rejects(d.deliver(x));assert.ok(!core.calls.some(([m])=>['terminal.send','terminal.kill'].includes(m)))
})
test('missing identity, wrong recipient, packet conflict, post-commit loss',async t=>{
  const {d,x,core}=setup(t,{drop:true})
  for(const y of [{...x,identity:null},{...x,seat:'other'},{...x,identity:{...identity,actor:'intruder'}}])
    assert.throws(()=>d.deliver(y))
  assert.equal(core.calls.length,0)
  await assert.rejects(d.deliver(x));assert.throws(()=>d.deliver({...x,bytes:Buffer.from('different')}))
  assert.equal(core.calls.filter(([m])=>m==='terminal.send').length,1)
})
test('revocation between install and send refuses; no post-revocation input',async t=>{
  let n=0
  const {d,x,core}=setup(t,{},{live:async()=>{if(++n===2)throw Error('inactive')}})
  await assert.rejects(d.deliver(x))
  assert.ok(core.calls.some(([m])=>m==='terminal.run'));assert.ok(!core.calls.some(([m])=>m==='terminal.send'))
})
test('AC-32 refresh distinguishes finished CLI and unreachable remote, never dispatchable',async t=>{
  const mode={}, {d,x,r,s}=setup(t,mode)
  await d.deliver(x);await s();mode.get={state:'finished',foreground:null}
  assert.equal((await d.refresh(identity,'d','dev')).health,'exited')
  const r2={...r,machine:'vm',bin:'/n7/bin',sharedMountVerified:true,
    ref:'d2',job:'j2',visibleSpool:'/seat/inbox'}
  const remote=fake(mode);delete mode.get
  const manager=createDispatch({routes:[r2],core:remote,lease,live:async()=>{}})
  await manager.deliver({...x,ref:'d2'});await manager.settled(identity,'d2','dev')
  assert.equal(remote.t.address,'vm/t19')
  assert.ok(remote.calls.some(([m,p])=>m==='terminal.send' && p.text.includes('/seat/inbox/')))
  mode.offline=true
  const v=await manager.refresh(identity,'d2','dev');assert.equal(v.health,'unreachable');assert.equal(v.canDispatch,false)
})
test('receipt belongs to actual ledger tuple; prior generation cannot close current work',async t=>{
  const {d,x,s}=setup(t);await d.deliver(x);await s()
  const read=(o={})=>async()=>({event:{actor:'dev',command:{id:'z',kind:'receipt',task:'T',seat:'dev',
    gen:1,job:'j',rev:1,work:'BLOCKED',cand:'1'.repeat(40),text:'check failed',...o}}})
  for(const o of [{gen:0},{job:'old'},{work:'PASS'},{seat:'review'}])
    await assert.rejects(d.receipt(identity,'d','dev','z',read(o)))
  assert.equal((await d.receipt(identity,'d','dev','z',read())).receipt.work,'BLOCKED')
})
test('AC-12 HEAD plus staged/tracked/untracked changes; exact managed .meta only',t=>{
  const root=temp(t),{tree,repo,parent,meta,base}=savedRepo(root)
  assert.equal(readlinkSync(join(tree.cwd,'.meta')),meta)
  assert.ok(inspectCandidate(tree,base).sameCleanCommit)
  assert.equal(inspectCandidate(tree,'0'.repeat(40)).sameCleanCommit,false)
  writeFileSync(join(tree.cwd,'source.txt'),'changed')
  assert.equal(inspectCandidate(tree,base).label,'含未提交内容')
  execFileSync('git',['-C',tree.cwd,'add','--','source.txt'],{env:{PATH:'/usr/bin:/bin',HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}})
  assert.equal(inspectCandidate(tree,base).dirty,true)
  execFileSync('git',['-C',tree.cwd,'restore','--staged','--','source.txt'],{env:{PATH:'/usr/bin:/bin',HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}})
  writeFileSync(join(tree.cwd,'source.txt'),'fixture\n');writeFileSync(join(tree.cwd,'new'),'untracked')
  assert.equal(inspectCandidate(tree,base).sameCleanCommit,false)
  unlinkSync(join(tree.cwd,'new'));unlinkSync(join(tree.cwd,'.meta'))
  assert.ok(inspectCandidate(tree,base).dirty)
  assert.throws(()=>prepareWriter({repo,parent,leaf:'second',branch:tree.branch,base,meta}))
  claimWriter(tree,'only');assert.throws(()=>claimWriter(tree,'other'))
})
test('isolated read-only review of pinned commit, not current writer changes',t=>{
  const root=temp(t),{repo,parent,base,tree}=savedRepo(root)
  writeFileSync(join(tree.cwd,'source.txt'),'work in progress')
  const r=prepareReview({repo,parent,leaf:'audit',base})
  try{
    assert.equal(readFileSync(join(r.cwd,'source.txt'),'utf8'),'fixture\n')
    assert.equal(statSync(join(r.cwd,'source.txt')).mode&0o222,0)
    assert.throws(()=>statSync(join(r.cwd,'.git')))
  } finally {chmodSync(r.cwd,0o700)} // our own sandbox only
})

test('a held draft blocks the real coordination gate; observers cannot implicitly claim input',()=>{
  assert.throws(()=>inputGate({}))
  const gate=inputGate({exclusiveController:true}),scope={machine:'local',seat:'dev',project:'p'}
  const draft=gate.holdHuman(scope)
  assert.throws(()=>gate.lease(scope));draft.release()
  const d=gate.lease(scope);assert.ok(d.assertClear())
  assert.throws(()=>gate.holdHuman(scope));d.release();assert.equal(d.assertClear(),false)
})
