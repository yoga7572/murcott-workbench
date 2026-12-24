import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {connect} from '../plugin/murcott-ledger/worker/murcott.mjs'
import {attach,signIn} from '../plugin/murcott-ledger/worker/launch.mjs'
import activate,{deactivate} from '../plugin/murcott-ledger/worker/main.mjs'
import {receiptTail} from '../plugin/murcott-ledger/worker/receipt-tail.mjs'
import {startConfigured} from '../plugin/murcott-ledger/worker/start.mjs'

function http(replies) {
  const calls=[]
  return {calls,request(url,options,callback) {
    const req=new EventEmitter()
    req.end=body=>{
      calls.push({url,options,body:body===undefined?undefined:JSON.parse(body)})
      const reply=replies.shift()
      queueMicrotask(()=>{
        if(reply instanceof Error){req.emit('error',reply);return}
        const res=new EventEmitter()
        Object.assign(res,{statusCode:reply.status??200,headers:reply.headers??{}})
        callback(res)
        res.emit('data',Buffer.from(JSON.stringify(reply.body)))
        res.emit('end')
      })
    }
    return req
  }}
}
const origin='http://127.0.0.1:12345', root='/isolated/root', repo='/isolated/repo'
const keep=()=>{let v;return {get:()=>v,set:x=>{v=x}}}
test('C client signs in, retains cookie, projects receipt without truncating data',async()=>{
  const text='A'.repeat(17000)+'最後'
  const h=http([{body:{},headers:{'set-cookie':['sid=fixture; HttpOnly']}},{body:{tasks:[{id:'task',stage:'working'}]}},
    {body:{task:{title:'title'},cards:[{type:'candidate',cand:'sha',checks:{state:'passed'},receipt:{work:'DONE',text},counters:[],actions:[]}]}}])
  const c=connect(origin,{request:h.request})
  await c.login('once')
  assert.equal(c.cookie,'sid=fixture')
  const read=await c.read()
  assert.equal(read.tasks[0].rounds[0].said.text,text)
  assert.equal(receiptTail(text),text.slice(-4000))
  assert.equal(h.calls[1].options.headers.Cookie,'sid=fixture')
  assert.equal(h.calls[0].options.headers.Origin,origin)
})
test('C saved session is reused, expired session or refused host is restarted',async()=>{
  const saved=keep()
  const login=http([{body:{},headers:{'set-cookie':['sid=first']}}])
  await signIn(origin+'/#code=once',saved,{root,repo},o=>connect(o,{request:login.request}))
  assert.equal(JSON.parse(saved.get()).cookie,'sid=first')
  const alive=http([{body:{tasks:[]}}])
  let started=0
  const h=await attach(root,saved,{},{
    client:(o,opts)=>connect(o,{...opts,request:alive.request}),
    launch:()=>{started++;throw Error('must not start')}
  })
  assert.equal(h.repo,repo);assert.equal(started,0)
  for(const refusal of [{status:401,body:{code:'unauthorized'}},Object.assign(Error('refused'),{code:'ECONNREFUSED'})]){
    const next=http([refusal,{body:{},headers:{'set-cookie':['sid=second']}}])
    const joined=await attach(root,saved,{},{
      client:(o,opts)=>connect(o,{...opts,request:next.request}),
      launch:async r=>{assert.equal(r,root);started++;return {url:origin+'/#code=second',repo}}
    })
    assert.equal(joined.cookie,'sid=second')
  }
  assert.equal(started,2)
})
test('C unexpected host error is not treated as a stale login',async()=>{
  const saved=keep();saved.set(JSON.stringify({root,origin,repo,cookie:'sid=old'}))
  const wire=http([{status:500,body:{error:'broken',code:'internal'}}])
  await assert.rejects(attach(root,saved,{},{
    client:(o,opts)=>connect(o,{...opts,request:wire.request}),
    launch:()=>{throw Error('unexpected restart')}
  }),e=>e.status===500 && e.code==='internal' && e.message==='broken')
})
test('C start configured only uses selected root and Orca home',async()=>{
  const result=await startConfigured(root,{
    read:(path,encoding)=>{assert.equal(path,root+'/app.json');assert.equal(encoding,'utf8')
      return JSON.stringify({project:{repo},terminal:{backend:'orca',home:'/isolated/home'}})},
    start:async opts=>{assert.deepEqual(opts,{root,homes:{claude:'/isolated/home/.claude/projects',codex:'/isolated/home/.codex/sessions'}});return {url:origin+'/#code=once'}}
  })
  assert.equal(result.repo,repo);assert.equal(result.url,origin+'/#code=once')
})
function api(settings) {
  const handlers=new Map(),logs=[],events=[]
  return {handlers,logs,events,orca:{settings:{get:async k=>settings[k],set:async(k,v)=>{settings[k]=v}},
    secrets:keep(),panels:{handle:(k,f)=>handlers.set(k,f),post:(...a)=>events.push(a)},
    host:{call:async()=>{}},commands:{register:()=>{}},log:m=>logs.push(m)}}
}
test('C unconfigured host explicitly needs login and refuses writes',async()=>{
  const x=api({source:'host',root:''})
  await activate(x.orca,{attachHost:()=>{throw Error('must not attach')}})
  try{
    assert.deepEqual(await x.handlers.get('ledger.read')(),{source:'host',writable:false,tasks:[],needsLogin:true})
    await assert.rejects(x.handlers.get('ledger.start')({text:'do work'}),/尚未連上/)
  }finally{deactivate()}
})
test('C host read failure is logged; subsequent panel request exposes it',async()=>{
  const x=api({source:'host',root})
  await activate(x.orca,{attachHost:async()=>{throw Error('host down')}})
  try{
    assert.ok(x.logs.some(s=>s.includes('host down')))
    await assert.rejects(x.handlers.get('ledger.read')(),/host down/)
  }finally{deactivate()}
})
test('the host starter runs as a program where Node has no import.meta.main, and not when imported',t=>{
  const dir=mkdtempSync(join(tmpdir(),'start-'));t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const start=fileURLToPath(new URL('../plugin/murcott-ledger/worker/start.mjs',import.meta.url)), link=join(dir,'link.mjs'), old=join(dir,'old.mjs')
  symlinkSync(start,link)
  writeFileSync(old,`import {registerHooks} from 'node:module'
registerHooks({load(url,context,next) {const r=next(url,context)
  return url.endsWith('/worker/start.mjs') ? {...r,source:'import.meta.main=undefined;'+r.source} : r}})`)
  const run=(...args)=>spawnSync(process.execPath,['--import',pathToFileURL(old).href,...args],{encoding:'utf8'})
  // There is no app.json, so a program that does start says so and opens nothing.
  for(const file of [start,link]) {const r=run(file,dir);assert.equal(r.status,1,file);assert.match(r.stderr,/ENOENT.*app\.json/)}
  const r=run('--input-type=module','-e','await import('+JSON.stringify(pathToFileURL(start).href)+')')
  assert.deepEqual([r.status,r.stderr],[0,''])
})
