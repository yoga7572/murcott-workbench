import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, truncateSync, statSync, existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {append as put, show as see, event} from './ledger.mjs'
import {brief, demo, room, search, DEMO_PROJECT as P} from './room.mjs'

const append = (dir, who, c) => put(dir, P, who, c)
const show = (dir, task) => see(dir, P, task)
const cli = fileURLToPath(new URL('./room.mjs', import.meta.url))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'workbench-'))
  t.after(() => {
    rmSync(root, {recursive:true,force:true})
    assert.equal(existsSync(root),false)
  })
  const dir = join(root,'room')
  demo(dir)
  const read = () => show(dir,'export')
  const event = id => read().history.find(e => e.command.id===id).command
  return {dir,read,event}
}

test('a shortened final page rejects both read and append', t=>{
  const {dir,read}=fixture(t)
  const file=join(dir,'ledger.sqlite')
  truncateSync(file,statSync(file).size-1)
  assert.throws(read)
  assert.throws(()=>room('note',dir,P,'export','x'))
})

test('same job cannot erase rejection by delivering a different candidate', t=>{
  const {dir,read,event}=fixture(t)
  const prior=read()
  assert.throws(()=>append(dir,'developer',{...event('c1'),id:'late',cand:'other'}),/dispatch/)
  assert.deepEqual(read(),prior)
  const stale={...event('j1'),id:'j2',verdict:'PASS',ref:'done1',text:'first review only'}
  assert.throws(()=>append(dir,'product',stale),/stale review/)
  assert.equal(read().verdict,'FAIL')
  append(dir,'product',{...stale,ref:'j1',text:'explicit correction'})
  assert.equal(read().verdict,'PASS')
  assert.equal(brief(read()).previousFailure.id,'j1')
})

test('a new dispatch keeps the last rejection visible without carrying its verdict', t=>{
  const {dir,read,event}=fixture(t)
  append(dir,'product',{...event('job1'),id:'job2',gen:2,job:'dev-2'})
  const current=brief(read())
  assert.equal(current.previousFailure.id,'j1')
  assert.equal(current.verdict,'UNDECIDED')
  assert.equal(current.report,null)
  // The review line on csv-v1 is not replaced by re-dispatching the build
  // line, so its counterexample and the question it prompted stay current.
  assert.deepEqual(current.counterexamples.map(x=>x.id),['ex1'])
  assert.deepEqual(current.reviewerCounterexamples.map(x=>x.id),['ex1'])
  assert.deepEqual(current.questions.map(x=>x.id),['ask1'])
  assert.equal(current.proposal,null)
  assert.equal(current.lines.find(l=>l.line==='check').candidate,'csv-v1')
})

test('a dropped append response can be reconciled by reopening the receipt, without sending again', t=>{
  const {dir,read,event}=fixture(t)
  const cmd={...event('q1'),scope:'aside',id:'stable-1',text:'收到吗？'}
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./ledger.mjs',import.meta.url)),'append',dir,P,'reviewer'],
    {input:JSON.stringify(cmd),stdio:['pipe','ignore','pipe']})
  assert.equal(result.stdout,null)
  const hits=read().history.filter(x=>x.command.id===cmd.id)
  assert.deepEqual(hits.map(({seq,...x})=>x),[{actor:'reviewer',command:cmd,obsolete:false}])
  assert.equal(read().verdict,'FAIL')
})

test('separate context for a new reader survives 50 questions and a long tool log', t=>{
  const {dir,read}=fixture(t)
  const initial=brief(read())
  for(let i=0;i<50;i++) room('note',dir,P,'export','旁问 '+i+' 需要支持其他格式吗？')
  append(dir,'developer',{task:'export',kind:'reply',ref:'c1',id:'log',text:'output line\n'.repeat(5000)})
  const current=read()
  assert.deepEqual(brief(current),initial)
  assert.equal(search(current,'旁问 49').total,1)
  assert.equal(search(current,'短号码').messages.some(x=>x.id==='r1'),true)
  assert.equal(search(current,'ex1').messages.some(x=>x.id==='ex1'),true)
  assert.equal(search(current).messages.length,25)
  assert.equal(initial.original.id,'q1')
  assert.equal(initial.counterexamples[0].id,'ex1')
  assert.equal(initial.questions[0].id,'ask1')
})

test('I 按编号直达原件不受 50 条后续提及影响，搜索回报总数并说明截断', t=>{
  const {dir}=fixture(t)
  const text='node --test --test-name-pattern="same job" integration.test.mjs'
  append(dir,'developer',{task:'export',kind:'reply',ref:'done1',id:'orig-run',text})
  for(let i=0;i<50;i++) room('note',dir,P,'export','旁问 '+i+'：orig-run 还要再跑吗？')
  const hit=event(dir,P,'export','orig-run')
  assert.deepEqual([hit.id,hit.actor,hit.kind,hit.text,hit.obsolete],['orig-run','developer','reply',text,false])
  assert.equal(hit.seq,10)
  assert.deepEqual(room('get',dir,P,'export','orig-run'),hit)
  const r=spawnSync(process.execPath,[cli,'get',dir,P,'export','orig-run'],{encoding:'utf8'})
  assert.equal(r.status,0,r.stderr); assert.deepEqual(JSON.parse(r.stdout),hit)
  const found=search(show(dir,'export'),'orig-run')
  assert.deepEqual([found.total,found.shown,found.truncated,found.limit],[51,25,true,25])
  assert.equal(found.messages.some(x=>x.id==='orig-run'),false) // ranking alone loses it
  assert.throws(()=>event(dir,P,'export','no-such-id'),/no event/)
  assert.throws(()=>event(dir,P,'other-task','orig-run'),/no event/)
})

test('M README 示例：demo 后 brief、view、note、get 命令行照跑', t=>{
  const root=mkdtempSync(join(tmpdir(),'workbench-cli-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'data')
  const run=(...args)=>{
    const r=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'})
    assert.equal(r.status,0,r.stderr)
    return JSON.parse(r.stdout)
  }
  assert.deepEqual(run('demo',dir),{initialized:true,project:'demo'})
  const b=run('brief',dir,'demo','export')
  assert.deepEqual([b.verdict,b.work,b.candidate,b.counterexamples[0].id],['FAIL','DONE','csv-v1','ex1'])
  assert.ok(run('view',dir,'demo','export','123').messages.some(x=>x.id==='ex1'))
  const n=run('note',dir,'demo','export','Which cases still fail?')
  assert.equal(n.messages[0].text,'Which cases still fail?')
  assert.equal(run('get',dir,'demo','export','ex1').actor,'reviewer')
  const bad=spawnSync(process.execPath,[cli,'brief',dir,'elsewhere','export'],{encoding:'utf8'})
  assert.notEqual(bad.status,0); assert.match(bad.stderr,/project mismatch/)
})
