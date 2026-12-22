import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync,existsSync,mkdirSync,readFileSync,renameSync,symlinkSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openRecycle } from '../core/dispatch/recycle.mjs'
import { prepareWriter,prepareReview,removeReview,removeWriter } from '../core/dispatch/workspace.mjs'
import { parentProblem } from '../core/preflight.mjs'
import { ASK,DONE,boot,deliver,gitIn,judge,looked,opened,project,releaseOf,until } from './app-fixture.mjs'

async function app(t,options) {
  const x=await boot(t,options)
  await x.ui.post('/ui/tasks',{id:'T1',title:'test',text:ASK,acceptance:DONE})
  return x
}
function plain(t,options) {
  const p=project(t), dir=join(p.data,'recycle'), r=openRecycle(dir,options)
  t.after(()=>r.close())
  const plan={repo:p.repo,parent:p.trees,leaf:'w',branch:'murcott/w',meta:p.meta,base:p.base}
  return {p,dir,r,plan}
}
const check=(x,cand)=>x.ui.post('/ui/tasks/T1/check',{id:'run',cand})
async function result(x) {
  let card
  await until(async()=>!!(card=(await x.ui.get('/ui/tasks/T1')).cards.find(c=>c.type==='check')))
  return card
}
test('A1: a missing checkout with no release receipt is unreadable',async t=>{
  const x=await app(t,{commands:['true']}), {term,cand}=await deliver(x,'d1','new\n')
  renameSync(term.cwd,term.cwd+'.saved');await check(x,cand)
  assert.equal((await result(x)).reason,'unreadable')
})
test('A2: commit success and the checkout at completion are independent',async t=>{
  const p=project(t), gate=join(p.root,'start'), done=join(p.root,'done')
  const config=join(p.data,'app.json'), c=JSON.parse(readFileSync(config))
  c.project.checks=[`touch '${gate}'; n=0; while [ ! -e '${done}' ] && [ $n -lt 200 ]; do sleep .05; n=$((n+1)); done; test -e '${done}'`]
  writeFileSync(config,JSON.stringify(c))
  const x=await app(t,{project:p}), {term,cand}=await deliver(x,'d1','new\n')
  await check(x,cand)
  try {await until(()=>existsSync(gate));writeFileSync(join(term.cwd,'old.txt'),'changed\n')}
  finally {writeFileSync(done,'')}
  const k=await result(x);assert.equal(k.state,'passed');assert.equal(k.checkoutAtFinish,'dirty')
  await x.restart();assert.equal((await result(x)).checkoutAtFinish,'dirty')
})
test('A3: item metadata alone does not enroll an unmanaged directory',async t=>{
  const {r,dir}=plain(t), id='20261222000000-aaaaaaaa', box=join(dir,id)
  mkdirSync(box);mkdirSync(join(box,'copy'))
  writeFileSync(join(box,'item.json'),JSON.stringify({name:'copy',at:0,role:'review'}))
  assert.ok(!r.list().some(i=>i.id===id))
  await r.empty([id]);r.sweep();await r.close()
  assert.ok(existsSync(join(box,'copy')))
})
test('A3: empty reports a pending Git registration and keeps its files until it can finish',async t=>{
  let cwd
  const {p,r,plan}=plain(t,{rename(from,to) {
    if(to===cwd) throw Error('rollback unavailable')
    renameSync(from,to)
  }})
  const tree=prepareWriter(plan);cwd=tree.cwd
  p.git('worktree','lock',cwd)
  const id=removeWriter(tree,0,r), [item]=r.list()
  assert.equal(item.id,id);assert.ok(!existsSync(cwd))
  const [failure,...others]=await r.empty([id])
  assert.equal(failure?.id,id);assert.match(failure.why,/locked/i);assert.deepEqual(others,[])
  assert.equal(readFileSync(join(item.path,'old.txt'),'utf8'),'bye\n')
  assert.equal(r.list()[0].id,id)
  assert.ok(p.git('worktree','list','--porcelain').split('\n').includes('worktree '+cwd))
  p.git('worktree','unlock',cwd)
  assert.deepEqual(await r.empty([id]),[])
  assert.ok(!existsSync(item.path));assert.deepEqual(r.list(),[])
  assert.ok(!p.git('worktree','list','--porcelain').split('\n').includes('worktree '+cwd))
})
test('A4: a rejected seat probe is shown as unknown in setup',async t=>{
  const p=project(t), codex=join(p.root,'codex'), file=join(p.data,'app.json')
  writeFileSync(codex,'#!/bin/sh\nexit 0\n',{mode:0o700})
  const config=JSON.parse(readFileSync(file))
  config.seats[2].command=[codex,'-c','a\0b']
  writeFileSync(file,JSON.stringify(config))
  const x=await boot(t,{project:p});await looked(x);await looked(x)
  const {setup}=await x.ui.get('/ui/state')
  const warning=setup.find(i=>i.code==='seat_env_unknown' && i.seat===config.seats[2].name)
  assert.ok(warning,'the rejected probe must not look healthy')
  assert.ok(typeof warning.why==='string' && warning.why.trim().length>0)
})
test('A5: a private but unwritable parent gets an actionable refusal',t=>{
  const p=project(t);chmodSync(p.trees,0o500)
  try {const e=parentProblem(p.trees);assert.equal(e?.code,'parent_not_private');assert.match(e.detail.fix,/chmod 700/)}
  finally {chmodSync(p.trees,0o700)}
})
test('A6: a marked tracked file cannot get a host pass',async t=>{
  const x=await app(t,{commands:['true']}), {git,cand}=await deliver(x,'d1','new\n')
  git('update-index','--assume-unchanged','old.txt');await check(x,cand)
  const k=await result(x);assert.equal(k.state,'skipped');assert.equal(k.reason,'dirty')
})
test('A7: substitution before first collection leaves the new folder alone',t=>{
  const {r,plan}=plain(t), tree=prepareReview(plan)
  renameSync(tree.cwd,tree.cwd+'.original');mkdirSync(tree.cwd)
  assert.throws(()=>removeReview(tree,r,{ref:'r1'}),/identity/)
  assert.ok(existsSync(tree.cwd));assert.deepEqual(r.list(),[])
})
function withModules(t,options) {
  const a=plain(t,options), tree=prepareWriter(a.plan), g=gitIn(tree.cwd,a.p.home)
  const modules=join(g('rev-parse','--absolute-git-dir'),'modules')
  mkdirSync(modules);writeFileSync(join(modules,'fixture'),'preserve')
  return {...a,tree,modules}
}
test('B1: the recovery inventory names the separate module store',t=>{
  const {tree,r,dir}=withModules(t), id=removeWriter(tree,0,r)
  assert.equal(r.list()[0].modules,join(dir,id,'modules'))
})
test('B2: a cross-device module store remains recoverable at its real path',t=>{
  const {tree,r,modules}=withModules(t,{rename(a,b) {
    if(a===modules) throw Object.assign(Error('different devices'),{code:'EXDEV'})
    renameSync(a,b)
  }})
  removeWriter(tree,0,r);assert.ok(!existsSync(tree.cwd))
  assert.equal(readFileSync(join(r.list()[0].modules,'fixture'),'utf8'),'preserve')
})
test('B3: a new folder at a released path is not a writer or a continuation',async t=>{
  const x=await app(t,{max:1}), {term,cand}=await deliver(x,'d1','new\n')
  await judge(x,'j1',cand,'PASS');await releaseOf(x);mkdirSync(term.cwd)
  writeFileSync(join(term.cwd,'mine'),'mine');await x.restart()
  const w=(await x.ui.get('/ui/state')).worktrees
  assert.equal(w.used,0);assert.deepEqual(w.held,[])
  const next=await opened(x,'d2');assert.notEqual(next.cwd,term.cwd)
  assert.equal(readFileSync(join(term.cwd,'mine'),'utf8'),'mine')
})
test('B4: detached history and worktree-local refs remain referenced',t=>{
  const {p,r,plan}=plain(t), tree=prepareWriter(plan), g=gitIn(tree.cwd,p.home)
  g('checkout','-q','--detach');g('commit','-qm','detached','--allow-empty')
  const detached=g('rev-parse','HEAD');g('checkout','-q',tree.branch)
  g('update-ref','refs/worktree/foo',p.base)
  const id=removeWriter(tree,0,r), prefix='refs/murcott/recovered/'+id
  assert.equal(p.git('rev-parse',prefix+'/head/'+detached),detached)
  assert.equal(p.git('rev-parse',prefix+'/local/foo'),p.base)
})
test('B5: a symbolic recycle root gives its path and a non-destructive remedy',t=>{
  const p=project(t), dir=join(p.data,'recycle');symlinkSync(p.trees,dir)
  assert.throws(()=>openRecycle(dir),e=>e.message.includes(dir) && /symbolic link/.test(e.message) && /move the link aside/.test(e.message))
})
