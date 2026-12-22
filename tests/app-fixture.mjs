import './own-home.mjs'
import assert from 'node:assert/strict'
import http from 'node:http'
import { execFile,execFileSync } from 'node:child_process'
import { mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { until } from './patience.mjs'
import { startApp } from '../core/app.mjs'

export const seatCLI=fileURLToPath(new URL('../core/dispatch/bin/murcott',import.meta.url))
export const ASK='从符號連結啟動時什麼都不做，還回報成功。🍇', DONE='四個入口都有連結路徑測試'

// Implements the documented backend interface in memory. `mode` breaks one call.
export function fakeTerminal() {
  const terminals=[], mode={}
  const find=h=>terminals.find(t=>t.address===h.address && t.label===h.label)
  const lost=()=>Object.assign(Error('unreachable'),{notSent:true})
  return {terminals,mode,looks:0,
    async create(o) {
      if(mode.create==='refused') throw lost()
      const t={...o,address:'t'+(terminals.length+1),alive:true,exit:null,status:null,turn:0,typed:[]}
      terminals.push(t)
      if(mode.create==='ack-lost') throw Error('lost')
      return {address:t.address,label:t.label}
    },
    async inspect(h) {
      await mode.hold
      const none={alive:null,exit:null,foreground:null,idle:null,turn:null,status:null}
      if(mode.down) return none
      const t=find(h);if(!t) return {...none,alive:false}
      return {alive:t.alive,exit:t.exit,foreground:null,idle:t.status && ['idle','done'].includes(t.status),
        turn:t.status ? t.turn : null,status:t.status}
    },
    async send(h,text) {
      if(mode.send==='refused') throw lost()
      const t=find(h);t.typed.push(text)
      if(mode.send==='ack-lost') throw Error('lost')
      t.status='working';return {turn:t.turn,started:mode.started??true}
    },
    async read(h) {return {text:'$ '+(find(h).typed.at(-1)??'')+'\ntoken=abcdef123456\n',complete:false}},
    async close(h) {find(h).alive=false},
    async list(label) {
      this.looks++
      if(mode.down) throw lost()
      return terminals.filter(t=>!label || t.label===label).map(t=>({address:t.address,label:t.label}))
    }}
}
export function gitIn(cwd,home) {
  return (...a)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',cwd,...a],{encoding:'utf8',
    stdio:['ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin',HOME:home,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
      GIT_AUTHOR_NAME:'F',GIT_COMMITTER_NAME:'F',GIT_AUTHOR_EMAIL:'f@example.invalid',GIT_COMMITTER_EMAIL:'f@example.invalid'}}).trim()
}
export function project(t,{max=5,terminal={backend:'herdr',socket:'/nonexistent/core.sock'},command=[process.execPath],
  commands=['node --test'],checks={auto:false}}={}) {
  const root=realpathSync(mkdtempSync('/tmp/ma-'))
  t.after(()=>{execFileSync('chmod',['-R','u+w',root]);rmSync(root,{recursive:true,force:true})})
  const p=Object.fromEntries(['repo','meta','trees','web','home','data'].map(n=>[n,join(root,n)]))
  for(const d of Object.values(p)) mkdirSync(d,{mode:0o700})
  const git=gitIn(p.repo,p.home)
  git('init','-q','-b','main')
  writeFileSync(join(p.repo,'entry.mjs'),'one\ntwo\nthree\n');writeFileSync(join(p.repo,'old.txt'),'bye\n')
  git('add','.');git('commit','-qm','base')
  mkdirSync(join(p.meta,'prd'));writeFileSync(join(p.meta,'README.md'),'# 專案\n符號連結的說明\n')
  writeFileSync(join(p.meta,'prd','current.md'),'# 需求\n')
  writeFileSync(join(p.web,'index.html'),'<!doctype html><title>W</title>')
  const seat=(id,vendor)=>({id,name:id.toUpperCase(),vendor,command})
  writeFileSync(join(p.data,'app.json'),JSON.stringify({
    project:{id:'demo',name:'Demo',repo:p.repo,base:'main',meta:p.meta,checks:commands},
    worktrees:{parent:p.trees,max},terminal,...(checks ? {checks} : {}),
    seats:[seat('claude','anthropic'),seat('claude2','anthropic'),seat('codex','openai')]}))
  return {root,...p,git,base:git('rev-parse','HEAD')}
}
export function call(origin,method,path,{body,cookie,headers={},socketPath}={}) {
  const u=new URL(origin)
  return new Promise((yes,no)=>{
    const req=http.request({...(socketPath ? {socketPath} : {host:u.hostname,port:u.port}),method,path,agent:false,headers:{
      ...(cookie ? {Cookie:cookie} : {}),
      ...(method==='POST' ? {Origin:origin,'Content-Type':'application/json'} : {}),...headers}},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',no)
      res.on('end',()=>{const text=Buffer.concat(chunks).toString();let json=null
        try {json=JSON.parse(text)} catch {}
        yes({status:res.statusCode,headers:res.headers,text,json})})
    })
    req.on('error',no);req.end(body===undefined ? undefined : typeof body==='string' ? body : JSON.stringify(body))
  })
}
export async function signIn(app) {
  const r=await call(app.origin,'POST','/ui/login',{body:{code:app.url.split('#code=')[1]}})
  const cookie=r.headers['set-cookie']?.[0].split(';')[0]
  const ok=async(method,path,body)=>{
    const r=await call(app.origin,method,path,{cookie,body})
    if(r.status!==200) throw Object.assign(Error(method+' '+path+' -> '+r.status+' '+r.text),{status:r.status,...r.json})
    return r.json
  }
  return {login:r,cookie,get:p=>ok('GET',p),post:(p,b)=>ok('POST',p,b),raw:(m,p,o={})=>call(app.origin,m,p,{cookie,...o})}
}
export async function boot(t,options={}) {
  const p=options.project ?? project(t,options), backend=options.backend ?? fakeTerminal()
  const homes=options.homes ?? {claude:join(p.root,'native','claude'),codex:join(p.root,'native','codex')}
  const run=()=>startApp({root:p.data,web:p.web,backend,homes,...(options.after ? {after:options.after} : {}),...(options.clock ? {clock:options.clock} : {})}) // never the real session files
  let app=await run(), ui=await signIn(app)
  t.after(()=>app.close())
  return {p,backend,homes,get app(){return app},get ui(){return ui},
    async restart() {await app.close();app=await run();ui=await signIn(app)}}
}
export const cardOf=async(x,id,task='T1')=>(await x.ui.get('/ui/tasks/'+task)).cards.find(c=>c.id===id)
export { until }
// The host has looked at everything once more from beginning to end, so what it would do by
// itself is done. Its look begins with a list of the terminals; the second one ends the first.
export async function looked(x) {const from=x.backend.looks;await until(()=>x.backend.looks>=from+2,'the host looks again')}
// Acts as the program in the newest terminal, through the real seat command.
export function seat(term,args,input='') {
  return new Promise(yes=>{
    const c=execFile(process.execPath,[seatCLI,...args],{cwd:term.cwd,env:{HOME:'/nonexistent',...term.env}},
      (e,out,err)=>yes({code:e?.code??0,out,err}))
    c.stdin.on('error',()=>{});c.stdin.end(input)
  })
}
// One dispatch through its steps: opened and handed over, delivered, judged, released.
export async function opened(x,id,body={},task='T1') {
  await x.ui.post('/ui/tasks/'+task+'/dispatch',{id,seat:'claude',role:'dev',...body})
  await x.ui.post('/ui/dispatch/'+id+'/open',{id:id+'-o'})
  const term=x.backend.terminals.at(-1);term.status='idle';await until(async()=>(await cardOf(x,id,task)).actions.includes('send'))
  await x.ui.post('/ui/dispatch/'+id+'/send',{id:id+'-s'});return term
}
export async function deliver(x,id,text,task='T1') {
  const term=await opened(x,id,{},task), git=gitIn(term.cwd,x.p.home)
  writeFileSync(join(term.cwd,'entry.mjs'),text);git('add','-A');git('commit','-qm','work '+id)
  assert.equal((await seat(term,['candidate','n'])).code,0);assert.equal((await seat(term,['receipt','--done'],'ok\n')).code,0)
  term.status='idle';return {term,git,cand:git('rev-parse','HEAD')}
}
export const judge=(x,id,cand,verdict)=>x.ui.post('/ui/tasks/T1/judge',{id,cand,verdict,text:'because',seen:[],judged:null})
export const releaseOf=(x,ref='d1',body={})=>x.ui.post('/ui/dispatch/'+ref+'/release',{id:'r'+Math.random().toString(36).slice(2),...body})
