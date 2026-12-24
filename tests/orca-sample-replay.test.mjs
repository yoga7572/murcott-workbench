import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {mkdtempSync,mkdirSync,rmSync,readFileSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {open} from '../core/terminal/orca.mjs'

const document=JSON.parse(readFileSync(new URL('./orca-cli-samples.json',import.meta.url),'utf8'))
const entries=new Map(document.samples.map(entry=>[entry.name,entry]))
const label='11111111-2222-3333-4444-555555555555'
function replay(t,names) {
  const root=realpathSync(mkdtempSync('/tmp/orca-replay-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const cwd=join(root,'repo'),home=join(root,'home'),userData=join(root,'profile')
  for(const path of [cwd,home,userData])mkdirSync(path,{mode:0o700})
  const queue=[...names]
  const error=[]
  const backend=open({home,userData,runFile:(_bin,args,_opts,callback)=>{
    const child=new EventEmitter()
    const name=queue.shift()
    queueMicrotask(()=>{
      child.emit('spawn')
      try {
        // Only adapt the captured path; do not manufacture missing result fields.
        const shot=name==='synthetic-wait-ok' ? {args:['terminal','wait'],exit:0,
          stdout:{ok:true,result:{terminal:{}},_meta:entries.get('terminal-show.ok').stdout._meta}} : entries.get(name)
        assert.ok(shot,'unexpected CLI command '+args.join(' '))
        assert.deepEqual(args.slice(0,2),shot.args.slice(0,2))
        callback(shot.exit?Object.assign(Error(name),{code:shot.exit}):null,
          JSON.stringify(shot.stdout).replaceAll('/WORK/repo',cwd))
      } catch(e) {error.push(e);callback(e,'')}
    })
    return child
  }})
  t.after(()=>{assert.deepEqual(error,[]);assert.deepEqual(queue,[])})
  const h=(name='terminal-show.ok')=>{
    const row=entries.get(name).stdout,t=row.result.terminal
    return {address:t.handle,incarnation:t.incarnationId,runtime:row._meta.runtimeId,label:t.title?.split(' ').at(-1)??label}
  }
  return {backend,h,launch:{argv:[process.execPath,'fixture'],cwd,env:{},label,name:'Seat'}}
}
const pre=['terminal-show.ok','agent-list.ok','synthetic-wait-ok']
test('recorded create/list/read/close including closed terminal',async t=>{
  const {backend,h,launch}=replay(t,['worktree-show.ok','terminal-create.ok','terminal-list.ok',
    'terminal-show.ok','terminal-read.ok','terminal-show.ok','terminal-close.ok','terminal-show.after-close'])
  const created=await backend.create(launch)
  assert.deepEqual(created,h())
  assert.deepEqual(await backend.list(label),[created])
  assert.deepEqual(await backend.read(created),{text:entries.get('terminal-read.ok').stdout.result.terminal.tail.join('\n'),complete:null})
  assert.equal((await backend.close(created)).alive,false)
})
test('recorded empty agents and timed out idle (B4)',async t=>{
  const {backend,h}=replay(t,['terminal-show.ok','agent-list.ok','terminal-wait-tui-idle.timeout'])
  assert.equal((await backend.inspect(h())).idle,false)
})
test('recorded send ACK with synthetic successful idle wait',async t=>{
  const {backend,h}=replay(t,[...pre,'terminal-send.ok'])
  assert.deepEqual(await backend.send(h(),'input'),{turn:null,started:null})
})
for(const name of ['terminal-send.fail','terminal-send.after-close','terminal-send.exited','terminal-send.app-not-running'])
  test('recorded '+name+' with synthetic successful idle wait',async t=>{
    const {backend,h}=replay(t,[...pre,name])
    await assert.rejects(backend.send(h(),'input'),e=>e.notSent===true)
  })
for(const [op,names] of [
  ['list',['terminal-list.fail','terminal-list.app-not-running']],
  ['read',['terminal-read.fail','terminal-read.app-not-running']],
  ['close',['terminal-close.fail','terminal-close.app-not-running']]
])for(const name of names)test('recorded '+name,async t=>{
  const {backend,h}=replay(t,[...(op==='list'?[]:['terminal-show.ok']),name])
  await assert.rejects(backend[op](h()))
})
for(const [name,alive] of [['terminal-show.fail',false],['terminal-show.app-not-running',null],
  ['terminal-show.after-close',false],['terminal-show.exited',false]])
  test('recorded '+name,async t=>{
    const {backend,h}=replay(t,[name])
    assert.equal((await backend.inspect(h(name.includes('exited')?name:'terminal-show.ok'))).alive,alive)
  })
for(const name of ['agent-list.fail','agent-list.app-not-running'])
  test('recorded '+name,async t=>{
    const {backend,h}=replay(t,['terminal-show.ok',name])
    assert.equal((await backend.inspect(h())).idle,null)
  })
for(const name of ['terminal-create.fail','terminal-create.app-not-running'])
  test('recorded '+name,async t=>{
    const {backend,launch}=replay(t,['worktree-show.ok',name])
    await assert.rejects(backend.create(launch))
  })
test('recorded unavailable worktree prevents create',async t=>{
  const {backend,launch}=replay(t,['worktree-show.app-not-running'])
  await assert.rejects(backend.create(launch))
})
test('recorded worktree missing stays missing after retry',async t=>{
  const {backend,launch}=replay(t,Array(21).fill('worktree-show.fail'))
  await assert.rejects(backend.create(launch),e=>e.code==='selector_not_found')
})
test('recorded unlabelled exited create is rejected',async t=>{
  const {backend,launch}=replay(t,['worktree-show.ok','terminal-create.exits'])
  await assert.rejects(backend.create(launch),/unexpected Orca launch acknowledgment/)
})
test('recorded cleanup ACK cannot establish identity for an unlabelled terminal',async t=>{
  const {backend,h}=replay(t,['terminal-show.exited'])
  await assert.rejects(backend.close(h('terminal-show.exited')),/terminal replaced/)
  // The recorded cleanup result belongs to a different, unlabelled terminal.
  assert.equal(entries.get('terminal-close.cleanup').stdout.result.close.handle,h('terminal-show.exited').address)
})
