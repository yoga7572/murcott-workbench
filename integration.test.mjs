import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, truncateSync, statSync, existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {append, show} from './ledger.mjs'
import {brief, demo, room, search} from './room.mjs'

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
  assert.throws(()=>room('note',dir,'export','x'))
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
  assert.equal(current.questions.length,0)
  assert.equal(current.counterexamples.length,0)
})

test('a dropped append response can be reconciled by reopening the receipt, without sending again', t=>{
  const {dir,read,event}=fixture(t)
  const cmd={...event('q1'),scope:'aside',id:'stable-1',text:'收到吗？'}
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('./ledger.mjs',import.meta.url)),'append',dir,'reviewer'],
    {input:JSON.stringify(cmd),stdio:['pipe','ignore','pipe']})
  assert.equal(result.stdout,null)
  const hits=read().history.filter(x=>x.command.id===cmd.id)
  assert.deepEqual(hits,[{actor:'reviewer',command:cmd,obsolete:false}])
  assert.equal(read().verdict,'FAIL')
})

test('separate context for a new reader survives 50 questions and a long tool log', t=>{
  const {dir,read}=fixture(t)
  const initial=brief(read())
  for(let i=0;i<50;i++) room('note',dir,'export','旁问 '+i+' 需要支持其他格式吗？')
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
