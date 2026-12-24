import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync,mkdirSync,readFileSync,readdirSync,readlinkSync,statSync,unlinkSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createDispatch } from '../core/dispatch/dispatch.mjs'
import { open as herdr } from '../core/terminal/herdr.mjs'
import { assertCapacity,claimWriter,inspectCandidate,prepareReview,prepareWriter } from '../core/dispatch/workspace.mjs'
import { core as fakeCore,route,savedRepo,seatEnv,temp } from './n7-fixture.mjs'

const BYTES=Buffer.from('原话 🍇\n')
function setup(t,mode={}) {
  const root=temp(t), spool=join(root,'spool');mkdirSync(spool,{mode:0o700})
  const core=fakeCore(mode), make=()=>createDispatch({terminal:herdr({core}),spool,bindWriter(){}})
  const d=make(), seen=[]
  d.register('d',route(root))
  const launch={argv:['/synthetic','a'],path:'/usr/bin:/bin',name:'dev',issue(){seen.push(1);return seatEnv}}
  const count=m=>core.calls.filter(([k])=>k===m).length
  return {root,spool,core,mode,make,d,launch,seen,count,open:(x=d)=>x.open('d',launch)}
}
test('open starts the program; send types one line that points at the exact packet',async t=>{
  const {d,core,open,count}=setup(t)
  assert.equal(d.status('d').phase,'none');await open()
  assert.deepEqual([d.status('d').phase,d.status('d').idle],['opened',true]);assert.equal(count('terminal.send'),0)
  assert.equal(await d.send('d',BYTES),BYTES.length)
  const [,sent]=core.calls.find(([m])=>m==='terminal.send')
  const path=JSON.parse(/Task packet: ("(?:[^"\\]|\\.)*")/.exec(sent.text)[1])
  assert.deepEqual(readFileSync(path),BYTES);assert.equal(sent.if,'idle');assert.equal(sent.force,false)
  assert.ok(!sent.text.includes('原话'));assert.ok(!sent.text.includes('fixture-only'))
  assert.equal(d.status('d').phase,'sent');assert.equal(d.status('d').ended,false)
  core.t.turn++;core.t.status={state:'done'};await d.poll('d');assert.equal(d.status('d').ended,true)
  await assert.rejects(d.send('d',BYTES),{code:'already_sent'});assert.equal(count('terminal.send'),1)
})
for(const [name,get] of [['working',{status:{state:'working'}}],['a dialog',{status:{state:'blocked',kind:'permission'}}],
  ['no status report',{reported:false,status:null}],['another program at the address',{created_ms:124}]])
test('send refuses '+name+', types nothing, and works once the terminal is idle',async t=>{
  const {d,mode,open,count}=setup(t);await open()
  mode.get=get;await assert.rejects(d.send('d',BYTES),{code:'not_idle',notSent:true});assert.equal(count('terminal.send'),0)
  delete mode.get;await d.send('d',BYTES);assert.equal(d.status('d').phase,'sent')
})
test('after a failed turn the Core says "error": typed only for a caller that knows the turn is over',async t=>{
  const {d,core,mode,open,count}=setup(t);await open()
  mode.get={status:{state:'error'}}
  const terminal=herdr({core}),h={address:core.t.address,created:core.t.created_ms,label:core.t.labels.murcott_dispatch}
  const now=await terminal.inspect(h);assert.deepEqual([now.idle,now.failed,now.status],[false,true,'error'])
  await assert.rejects(d.send('d',BYTES),{code:'not_idle',notSent:true})
  await assert.rejects(terminal.send(h,'words'),{message:'not_idle',notSent:true});assert.equal(count('terminal.send'),0)
  await terminal.send(h,'words',{turnOver:true})
  const [,sent]=core.calls.find(([m])=>m==='terminal.send');assert.equal(sent.text,'words');assert.equal(sent.force,false);assert.ok(!('if' in sent))
  mode.get={status:{state:'working'}};await assert.rejects(terminal.send(h,'words',{turnOver:true}),{message:'not_idle',notSent:true})
})
test('a refused send can be retried; a lost acknowledgment never is, also after a restart',async t=>{
  const {d,mode,open,make,count}=setup(t);await open()
  mode.refuse=true;await assert.rejects(d.send('d',BYTES),{code:'not_sent',notSent:true})
  assert.equal(d.status('d').phase,'opened')
  mode.refuse=false;mode.drop=true;await assert.rejects(d.send('d',BYTES),{code:'send_unknown',notSent:false})
  mode.drop=false
  for(const x of [d,make()]) {
    assert.equal(x.status('d').phase,'unsure')
    await assert.rejects(x.send('d',BYTES),{code:'already_sent'});await assert.rejects(open(x),{code:'already_sent'})
  }
  assert.equal(count('terminal.send'),2)
})
test('open finds a launch whose acknowledgment was lost instead of starting a second program',async t=>{
  const {d,mode,open,count,seen}=setup(t)
  mode.dropRun=true;await assert.rejects(open(),{code:'open_failed'});assert.equal(d.status('d').phase,'none')
  mode.dropRun=false;await open()
  assert.equal(d.status('d').phase,'opened');assert.equal(count('terminal.run'),1);assert.equal(seen.length,1)
})
test('after a restart open reattaches a live program and replaces a finished one',async t=>{
  const {mode,open,make,count,seen}=setup(t);await open()
  const again=make();assert.deepEqual([again.status('d').phase,again.status('d').seen],['opened',false])
  await open(again);assert.equal(again.status('d').seen,true);assert.equal(count('terminal.run'),1);assert.equal(seen.length,1)
  mode.get={state:'finished',exit_code:3};await again.poll('d')
  assert.deepEqual([again.status('d').alive,again.status('d').exit],[false,3])
  mode.after=()=>{delete mode.get};await open(again)
  assert.equal(count('terminal.run'),2);assert.equal(seen.length,2,'a new program gets a new credential')
})
test('the seat credential reaches the program environment and nothing on disk',async t=>{
  const {spool,core,d,open}=setup(t);await open();await d.send('d',BYTES)
  assert.ok(Object.values(core.env).includes('fixture-only'))
  for(const f of readdirSync(spool,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()))
    assert.ok(!readFileSync(join(f.parentPath,f.name),'utf8').includes('fixture-only'),f.name)
})
test('an interrupted checkout is finished, not duplicated; a full parent is refused and nothing is removed',t=>{
  const root=temp(t),{repo,parent,meta,base,tree}=savedRepo(root)
  unlinkSync(join(tree.cwd,'.meta'))
  const plan={repo,parent,leaf:'work',branch:tree.branch,base,meta}
  assert.throws(()=>prepareWriter(plan))
  assert.deepEqual(prepareWriter({...plan,resume:true}),tree)
  assert.doesNotThrow(()=>assertCapacity(parent,2))
  assert.throws(()=>assertCapacity(parent,1),{code:'worktree_limit',message:/1 of 1/})
  assert.ok(statSync(tree.cwd).isDirectory())
})
test('AC-12 HEAD plus staged/tracked/untracked changes; exact managed .meta only',t=>{
  const root=temp(t),{tree,repo,parent,meta,base}=savedRepo(root)
  assert.equal(readlinkSync(join(tree.cwd,'.meta')),meta)
  assert.ok(inspectCandidate(tree,base).sameCleanCommit)
  assert.equal(inspectCandidate(tree,'0'.repeat(40)).sameCleanCommit,false)
  writeFileSync(join(tree.cwd,'source.txt'),'changed')
  assert.equal(inspectCandidate(tree,base).label,'uncommitted changes')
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
