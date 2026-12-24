import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {reviewNotes} from '../plugin/murcott-ledger/worker/review-notes.mjs'
import activate,{deactivate} from '../plugin/murcott-ledger/worker/main.mjs'

const repo='/repo', root='/root-of-host', path='/worktree'
const dispatch={id:'d1',type:'dispatch',role:'dev',seat:'dev',gen:1,earlier:false,stage:'received'}
const candidate={id:'c1',type:'candidate',cand:'a'.repeat(40),dispatch:'d1',seat:'dev',actions:['counter','PASS'],verdict:null}
const notes={workspaceId:'ws',notes:[
  {id:'note-one',filePath:'src/a.mjs',startLine:null,lineNumber:2,body:'first counter',source:'diff'},
  {id:'note-two',filePath:'/worktree/src/b.mjs',startLine:3,lineNumber:5,body:'second counter',source:'diff'}
]}
async function setup(t,{active=true,fail=false}={}) {
  const calls=[],logs=[],events=new Map(),cards=active?[dispatch,candidate]:[]
  const h={root,repo,watch:()=>()=>{},read:async()=>({tasks:[]}),
    get:async p=>p==='/ui/state'?{project:{id:'p'},tasks:[{id:'T',stage:'deciding'}],worktrees:{held:[{task:'T',ref:'d1',seat:'dev'}]}}:{cards},
    post:async(p,b)=>{
      calls.push({p,b})
      if(fail)throw Error('host rejected counter')
      cards.push({id:b.id,type:'counter',cand:b.cand})
      return {task:'T'}
    }}
  const orca={
    settings:{get:async k=>({root,source:'host'})[k]},secrets:{get:async()=>null,set:async()=>{}},
    host:{call:async method=>method==='workspace.list'?{workspaces:[{id:'ws',kind:'worktree',path,hostId:'local'}],truncated:false}:{}},
    panels:{handle:()=>{},post:()=>{}},commands:{register:()=>{}},log:m=>logs.push(m),
    events:{on:(name,handler)=>{events.set(name,handler);return {dispose:()=>events.delete(name)}}}
  }
  await activate(orca,{attachHost:async()=>h,reviewOptions:{
    route:async()=>({project:'p',task:'T',ref:'d1',seat:'dev',gen:1,tree:{cwd:path,role:'dev'}}),canonical:p=>p
  }})
  t.after(deactivate)
  const deliver=()=>{assert.equal(typeof events.get('review.notes.sent'),'function','native note subscription');return events.get('review.notes.sent')(notes)}
  return {deliver,calls,logs}
}
test('D two delivered notes become distinct line counters; duplicate event does not resend',async t=>{
  const {deliver,calls}=await setup(t)
  await deliver()
  assert.equal(calls.length,2)
  assert.deepEqual(calls.map(({p,b})=>[p,b.cand,b.text,b.path,b.line]),[
    ['/ui/tasks/T/counter',candidate.cand,'first counter','src/a.mjs',2],
    ['/ui/tasks/T/counter',candidate.cand,'second counter','src/b.mjs',5]])
  assert.notEqual(calls[0].b.id,calls[1].b.id)
  await deliver();assert.equal(calls.length,2)
})
test('D no current candidate means no writes and a reason',async t=>{
  const {deliver,calls,logs}=await setup(t,{active:false})
  await deliver();assert.equal(calls.length,0)
  assert.ok(logs.some(s=>s.includes('no matching')))
})
test('D host refusal is surfaced, never marked as successful',async t=>{
  const {deliver,calls,logs}=await setup(t,{fail:true})
  await assert.rejects(deliver(),/host rejected counter/)
  assert.equal(calls.length,2)
  assert.ok(logs.some(s=>s.includes('host rejected counter')))
})

// Delivers to the notes module itself, with real directories behind the paths.
function direct(t) {
  const base=mkdtempSync(join(tmpdir(),'notes-')), real=join(realpathSync(base),'real'), alias=join(base,'alias')
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  mkdirSync(join(real,'src'),{recursive:true});writeFileSync(join(real,'src','a.mjs'),'')
  mkdirSync(join(base,'real-other'));writeFileSync(join(base,'real-other','x.mjs'),'')
  symlinkSync(real,alias)
  const posts=[],logs=[]
  const host={root:'/r',get:async p=>p==='/ui/state' ?
    {project:{id:'p'},tasks:[{id:'T',stage:'deciding'}],worktrees:{held:[{task:'T',ref:'d1',seat:'dev'}]}} : {cards:[dispatch,candidate]},
    post:async(p,b)=>{posts.push([b.path,b.text])}}
  const send=reviewNotes({need:async()=>host,log:m=>logs.push(m),
    workspaceList:async()=>({workspaces:[{id:'ws',kind:'worktree',path:alias,hostId:'local'}],truncated:false}),
    route:async()=>({project:'p',task:'T',ref:'d1',seat:'dev',gen:1,tree:{cwd:real,role:'dev'}})})
  return {base,real,alias,posts,logs,
    send:(...paths)=>send({workspaceId:'ws',notes:paths.map((filePath,i)=>({id:'n'+i,filePath,lineNumber:1,body:'b'+i}))})}
}
test('a note path is recognized through a symlinked workspace and its real path, also for deleted files',async t=>{
  const x=direct(t)
  await x.send(join(x.alias,'src/a.mjs'),join(x.real,'src/a.mjs'),'src/a.mjs',join(x.alias,'gone/b.mjs'),join(x.real,'gone/b.mjs'))
  assert.deepEqual(x.posts.map(p=>p[0]),['src/a.mjs','src/a.mjs','src/a.mjs','gone/b.mjs','gone/b.mjs'])
})
test('notes outside the workspace are refused and counted for the caller; the valid ones still go',async t=>{
  const x=direct(t)
  await assert.rejects(x.send(join(x.base,'real-other/x.mjs'),'../real-other/x.mjs',join(x.alias,'../real-other/x.mjs'),x.alias,'src/a.mjs'),
    e=>e.errors.length===4 && /^4 of 5 review notes not recorded: .*invalid counter location or body for n0/.test(e.message))
  assert.deepEqual(x.posts,[['src/a.mjs','b4']])
  assert.equal(x.logs.length,4)
})
