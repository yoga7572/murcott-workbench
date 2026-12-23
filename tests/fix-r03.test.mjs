import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync,mkdirSync,readdirSync,readFileSync,renameSync,writeFileSync } from 'node:fs'
import { basename,join } from 'node:path'
import { openRecycle } from '../core/dispatch/recycle.mjs'
import { prepareReview,removeReview } from '../core/dispatch/workspace.mjs'
import { ASK,DONE,boot,deliver,judge,project,until } from './app-fixture.mjs'

async function app(t) {
  const x=await boot(t,{commands:['true'],checks:{auto:false}})
  await x.ui.post('/ui/tasks',{id:'T1',title:'test',text:ASK,acceptance:DONE})
  return x
}

test('a damaged unrelated registry row survives restart without breaking state',async t=>{
  const x=await app(t);await deliver(x,'d1','new\n')
  const bad=join(x.p.data,'recycle.records','a'.repeat(64))
  writeFileSync(bad,'{"item":')
  await x.restart()
  assert.ok((await x.ui.get('/ui/state')).tasks.some(t=>t.id==='T1'))
  assert.equal(readFileSync(bad,'utf8'),'{"item":')
})

test('a replacement registry does not break reads or accept recycling',async t=>{
  const x=await app(t), {term,cand}=await deliver(x,'d1','new\n')
  await judge(x,'j1',cand,'PASS')
  const reg=join(x.p.data,'recycle.records')
  renameSync(reg,reg+'.held');mkdirSync(reg,{mode:0o700})
  assert.ok((await x.ui.get('/ui/state')).tasks.some(t=>t.id==='T1'))
  assert.ok((await x.ui.get('/ui/tasks/T1')).cards.some(c=>c.id==='d1'))
  await assert.rejects(x.ui.post('/ui/dispatch/d1/release',{id:'release'}))
  assert.ok(existsSync(term.cwd))
  await assert.rejects(x.ui.post('/ui/recycle/empty',{id:'empty',items:['20000101000000-abcdef00']}),
    {status:409,code:'recycle_failed'})
  assert.deepEqual(readdirSync(reg),[])
})

for(const change of [null,{ref:'other'},{from:'/other'},{branch:'other'},{repo:null},{copyKey:'copy:[]'}])
test('old release evidence only explains a skipped check: '+JSON.stringify(change),async t=>{
  const x=await app(t), {term,cand,git}=await deliver(x,'d1','new\n')
  await judge(x,'j1',cand,'PASS')
  const branch=git('branch','--show-current'), id='20000101000000-abcdef00'
  const box=join(x.p.data,'recycle',id), name=basename(term.cwd), path=join(box,name)
  // Recreate the old on-disk layout, without creating any modern receipt.
  mkdirSync(box);renameSync(term.cwd,path);x.p.git('worktree','prune','--expire','now')
  const item={task:'T1',ref:'d1',seat:'claude',line:'dev',gen:1,role:'dev',from:term.cwd,name,at:0,branch,...change}
  writeFileSync(join(box,'item.json'),JSON.stringify(item))
  await x.restart()
  await x.ui.post('/ui/tasks/T1/check',{id:'run',cand})
  let check;await until(async()=>!!(check=(await x.ui.get('/ui/tasks/T1')).cards.find(c=>c.type==='check')))
  assert.equal(check.state,'skipped');assert.equal(check.reason,change ? 'unreadable' : 'released_by_older')
  assert.deepEqual(check.results,[])
  const r=(await x.ui.get('/ui/state')).recycle
  assert.ok(!r.items.some(i=>i.id===id))
  assert.ok(r.legacy.some(i=>i.path===path && i.from===item.from && i.task==='T1'))
  await x.ui.post('/ui/recycle/empty',{id:'empty',items:[id]})
  assert.equal(readFileSync(join(path,'entry.mjs'),'utf8'),'new\n')
})

test('a replaced recycle folder does not hide what the registry says was released',async t=>{
  const p=project(t), dir=join(p.data,'recycle'), r=openRecycle(dir)
  t.after(()=>r.close())
  const tree=prepareReview({repo:p.repo,parent:p.trees,leaf:'w',branch:'murcott/w',base:p.base,meta:p.meta})
  removeReview(tree,r,{ref:'r1'})
  renameSync(dir,dir+'.held');mkdirSync(dir,{mode:0o700})
  assert.ok(r.released(tree,'r1'));assert.deepEqual(readdirSync(dir),[])
})
