import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { symlinkSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture,ok } from './n3-fixture.mjs'

// What the owner and each seat are shown must belong to the candidate it is
// shown under. Real host and real CLI; only the terminal is a fake sink.
const task=f=>f.api('GET',f.base+'/tasks/T').then(r=>r.task)
const packet=(f,seat)=>f.api('GET',f.base+'/packet',undefined,f.token(seat))
const review=(f,id,seat,line,gen,target)=>
  f.put(id,'dispatch',{rev:1,gen,job:'j-'+id,seat,line,role:'review',target})
const post=(f,seat,c)=>f.api('POST',f.base+'/events',{task:'T',...c},f.token(seat))
function commits(f) {
  const git=(...args)=>execFileSync('git',['-c','user.name=fixture','-c','user.email=fixture@invalid',
    '-c','commit.gpgsign=false',...args],{cwd:f.home,encoding:'utf8',
    env:{...f.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}}).trim()
  git('init','-q')
  return text=>{
    writeFileSync(join(f.home,'work.txt'),text+'\n');git('add','work.txt');git('commit','-qm',text)
    return git('rev-parse','HEAD')
  }
}

test('a DONE receipt is refused when the checkout is not the delivered candidate',{timeout:20000},async t=>{
  const f=await fixture(t);await f.seed();await f.dev();await f.deliver('d','dev')
  const run=(args,input='node --test: ok\n')=>f.cmd('dev',args,input,f.home)
  const commit=commits(f), first=commit('first')
  await ok(run(['candidate','first']))
  const second=commit('second')
  assert.notEqual((await run(['candidate','second'])).code,0)
  const moved=await run(['receipt','--done'])
  assert.equal(moved.code,1);assert.ok(moved.err.includes(first) && moved.err.includes(second),moved.err)
  assert.equal((await task(f)).work,'NO_RECEIPT')
  // Being stuck must stay reportable from the same checkout.
  await ok(run(['receipt','--blocked'],'needs a new dispatch\n'))
  assert.equal((await task(f)).work,'BLOCKED')
})

test('a DONE receipt accepts the prepared checkout with its .meta link',{timeout:20000},async t=>{
  const f=await fixture(t);await f.seed();await f.dev();await f.deliver('d','dev')
  const cand=commits(f)('first')
  symlinkSync(f.root,join(f.home,'.meta'))
  await ok(f.cmd('dev',['candidate','first'],'',f.home))
  await ok(f.cmd('dev',['receipt','--done'],'node --test: ok\n',f.home))
  const now=await task(f)
  assert.deepEqual([now.work,now.candidate,now.report.text],['DONE',cand,'node --test: ok\n'])
  // A reviewer works from an export without Git and must still be able to submit.
  await review(f,'ra','A','check',1,cand);await f.deliver('ra','A')
  await ok(f.cmd('A',['receipt','--done'],'reviewed\n'))
})

test('a DONE receipt over uncommitted changes says so before its evidence',{timeout:20000},async t=>{
  const f=await fixture(t);await f.seed();await f.dev();await f.deliver('d','dev')
  commits(f)('first');await ok(f.cmd('dev',['candidate','first'],'',f.home))
  writeFileSync(join(f.home,'work.txt'),'edited\n')
  await ok(f.cmd('dev',['receipt','--done'],'node --test: ok\n',f.home))
  assert.equal((await task(f)).report.text,'含未提交内容：\n M work.txt\n\nnode --test: ok\n')
})
