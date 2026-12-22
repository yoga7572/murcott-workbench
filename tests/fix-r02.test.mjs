import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync,lstatSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openRecycle } from '../core/dispatch/recycle.mjs'
import { folderId,markedProblem,prepareReview,prepareWriter,removeReview,removeWriter } from '../core/dispatch/workspace.mjs'
import { ASK,DONE,boot,deliver,judge,opened,project,releaseOf,until } from './app-fixture.mjs'

const json=p=>JSON.parse(readFileSync(p,'utf8'))
const save=(p,v)=>writeFileSync(p,JSON.stringify(v))
const digest=k=>createHash('sha256').update(k).digest('hex')
const wrongDev=p=>{const s=lstatSync(p,{bigint:true});return [s.dev+17n,s.ino,s.birthtimeNs].join(':')}
function recycle(t) {
  const p=project(t), dir=join(p.data,'recycle'), r=openRecycle(dir)
  t.after(()=>r.close())
  const plan={repo:p.repo,parent:p.trees,leaf:'w',branch:'murcott/w',base:p.base,meta:p.meta}
  return {p,dir,r,plan}
}
async function app(t,p) {
  const x=await boot(t,{project:p})
  await x.ui.post('/ui/tasks',{id:'T1',title:'test',text:ASK,acceptance:DONE})
  return x
}
function route(p,ref) {
  const tail=join('dispatch',digest(ref),'route.json')
  return join(p.data,readdirSync(p.data,{recursive:true}).find(k=>k.endsWith(tail)))
}
async function passed(x,cand) {
  await x.ui.post('/ui/tasks/T1/check',{id:'run',cand})
  let k;await until(async()=>!!(k=(await x.ui.get('/ui/tasks/T1')).cards.find(c=>c.type==='check')))
  assert.equal(k.state,'passed');assert.equal(k.checkoutAtFinish,'matches')
}

for(const cone of [true,false]) test('R1: real sparse '+(cone?'cone':'non-cone')+' passes checks and release',async t=>{
  const p=project(t,{commands:['true']})
  for(const d of ['inside','outside']) {mkdirSync(join(p.repo,d));writeFileSync(join(p.repo,d,'f'),'contents')}
  p.git('add','.');p.git('commit','-qm','nested files')
  const x=await app(t,p), {term,cand,git}=await deliver(x,'d1','new\n')
  git('sparse-checkout','set',...(cone ? ['--cone','inside'] : ['--no-cone','/*','!/outside/']))
  assert.ok(!existsSync(join(term.cwd,'outside/f')));assert.equal(git('ls-files','-v','outside/f'),'S outside/f')
  await passed(x,cand);await judge(x,'j1',cand,'PASS');await releaseOf(x)
  assert.ok(!existsSync(term.cwd))
})
test('R1: guard rejects present, included-but-marked and assumed files in a sparse checkout',t=>{
  const p=project(t), {git,repo}=p
  mkdirSync(join(repo,'away'));writeFileSync(join(repo,'away','x'),'x');git('add','.');git('commit','-qm','nested')
  git('sparse-checkout','set','--cone','selected')
  mkdirSync(join(repo,'away'),{recursive:true});writeFileSync(join(repo,'away','x'),'local')
  assert.equal(markedProblem(repo)?.detail.file,'away/x')
  rmSync(join(repo,'away'),{recursive:true})
  rmSync(join(repo,'old.txt'));git('update-index','--skip-worktree','old.txt')
  assert.equal(markedProblem(repo)?.detail.file,'old.txt')
  git('update-index','--no-skip-worktree','old.txt');git('restore','old.txt')
  git('update-index','--assume-unchanged','entry.mjs')
  assert.equal(markedProblem(repo)?.detail.file,'entry.mjs')
})

for(const suffix of ['','.records']) test('R2: release recreates the missing '+(suffix||'recycle')+' directory',async t=>{
  const {dir,r,plan}=recycle(t), tree=prepareReview(plan)
  rmSync(dir+suffix,{recursive:true})
  const id=removeReview(tree,r,{ref:'r1'})
  assert.equal(lstatSync(dir+suffix).mode&0o777,0o700);assert.equal(r.list()[0].id,id)
  assert.deepEqual(await r.empty([id]),[]);assert.ok(!existsSync(join(dir,id)))
})
for(const suffix of ['','.records']) for(const link of [true,false])
test('R2: guard refuses a replacement '+suffix+' directory, link='+link,t=>{
  const {dir,r,plan}=recycle(t), tree=prepareReview(plan), target=dir+suffix, other=target+'.foreign'
  renameSync(target,target+'.held');mkdirSync(other,{mode:0o700});writeFileSync(join(other,'mine'),'keep')
  if(link) symlinkSync(other,target);else renameSync(other,target)
  assert.throws(()=>removeReview(tree,r,{ref:'r1'}));assert.ok(existsSync(tree.cwd))
  assert.deepEqual(readdirSync(target),['mine'])
})

test('R3: legacy recycle and review copies are visible but outside empty and expiry',async t=>{
  const p=project(t,{commands:['true']}), x=await app(t,p), {cand}=await deliver(x,'d1','one\n')
  const term=await opened(x,'r1',{seat:'codex',role:'review',target:cand})
  const file=route(p,'r1'), old=json(file);delete old.tree.identity;save(file,old)
  const id='20000101000000-abcdef00', box=join(p.data,'recycle',id), path=join(box,'saved')
  mkdirSync(path,{recursive:true});writeFileSync(join(path,'mine'),'keep')
  save(join(box,'item.json'),{name:'saved',role:'dev',at:0})
  await x.restart()
  const result=(await x.ui.get('/ui/state')).recycle
  assert.ok(!result.items.some(i=>i.id===id))
  for(const [role,where] of [['dev',path],['review',term.cwd]]) {
    const entry=result.legacy.find(i=>i.path===where)
    assert.equal(entry?.role,role);assert.equal(entry.code,'legacy_unmanaged');assert.match(entry.reason,/not automatically deleted/)
  }
  await x.ui.post('/ui/recycle/empty',{id:'empty-legacy',items:[id,'r1']})
  const r=openRecycle(join(p.data,'recycle'));r.sweep();await r.close()
  assert.equal(readFileSync(join(path,'mine'),'utf8'),'keep');assert.ok(existsSync(term.cwd))
})

test('R4: a pre-upgrade dispatch still passes checks with a different recorded device',async t=>{
  const p=project(t,{commands:['true']}), x=await app(t,p), {term,cand}=await deliver(x,'d1','new\n')
  const file=route(p,'d1'), row=json(file);row.tree.identity=wrongDev(term.cwd);save(file,row)
  await x.restart();await passed(x,cand)
})
test('R4: old box, ref and hashed copy receipts remain usable after remount and empty',async t=>{
  const {dir,r,plan}=recycle(t), tree=prepareWriter(plan), old=wrongDev(tree.cwd)
  const key='copy:'+JSON.stringify([tree.repo,tree.cwd,tree.branch,old]), receipt=k=>join(dir+'.records',digest(k))
  const id=removeWriter(tree,0,r,{ref:'d1'}), box=join(dir,id), file=receipt('box:'+id), row=json(file)
  const prior=row.item.copyKey, refs=json(receipt('ref:d1'))
  row.box=wrongDev(box);row.item.identity=old;row.item.copyKey=key
  save(file,row);save(join(box,'item.json'),row.item);refs[0].identity=old;save(receipt('ref:d1'),refs)
  renameSync(receipt(prior),receipt(key))
  await r.close();const next=openRecycle(dir);t.after(()=>next.close())
  assert.equal(next.list()[0]?.id,id);assert.ok(next.released(tree,'d1',plan.base))
  assert.ok(next.releasedCopy(tree));assert.deepEqual(await next.empty([id]),[])
  assert.ok(!existsSync(box));assert.ok(next.releasedCopy(tree))
  assert.match(tree.identity,/^\d+:-?\d+$/)
})
test('R4: old review identity allows only the original folder, ignoring device alone',t=>{
  const {r,plan}=recycle(t), tree=prepareReview(plan), legacy={...tree,identity:wrongDev(tree.cwd)}
  renameSync(tree.cwd,tree.cwd+'.held');mkdirSync(tree.cwd)
  assert.throws(()=>removeReview(legacy,r,{ref:'r'}),/identity/)
  rmSync(tree.cwd,{recursive:true});renameSync(tree.cwd+'.held',tree.cwd)
  assert.equal(folderId(tree.cwd),legacy.identity.split(':').slice(1).join(':'))
  assert.equal(r.list().length,0);removeReview(legacy,r,{ref:'r'});assert.equal(r.list().length,1)
})
