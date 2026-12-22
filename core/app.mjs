import { existsSync,mkdirSync,readFileSync,realpathSync } from 'node:fs'
import { delimiter,dirname,isAbsolute,join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { keys,initProject,object } from './host-store.mjs'
import { startHost } from './host.mjs'
import { ident } from './ledger-auth.mjs'
import { createDispatch } from './dispatch/dispatch.mjs'
import { openRecords } from './ui/store.mjs'
import { openSessions } from './ui/session.mjs'
import { createSurface } from './ui/surface.mjs'

const WEB=fileURLToPath(new URL('../web',import.meta.url))
const need=(ok,why)=>{if(!ok) throw Error('設定檔 app.json：'+why)}
const text=s=>typeof s==='string' && s.trim().length>0
const dir=(p,why)=>{need(text(p) && isAbsolute(p) && existsSync(p),why+' 要是存在的絕對路徑');return realpathSync(p)}

// Everything here is chosen by the person who starts the host. It never holds a
// credential: seats use the login their native CLI already has.
export function loadConfig(root) {
  const file=join(root,'app.json')
  need(existsSync(file),'找不到 '+file+'；範例見 docs/app.example.json')
  const c=JSON.parse(readFileSync(file,'utf8'))
  need(keys(c,['project','worktrees','terminal','seats']) && object(c.project) && object(c.terminal),'欄位不對')
  const p=c.project, w=c.worktrees??{}, t=c.terminal
  need(keys(p,['id','name','owner','repo','base','meta','checks']) && ident(p.id),'project 欄位不對')
  need(ident(p.owner??'owner'),'project.owner 不對')
  need(Array.isArray(p.checks) && p.checks.length && p.checks.every(text),'project.checks 至少一條驗證命令')
  need(p.base===undefined || /^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(p.base),'project.base 不對')
  need(keys(w,['parent','max']) && (w.max===undefined || Number.isSafeInteger(w.max) && w.max>0),'worktrees 欄位不對')
  need(keys(t,['backend','socket']) && /^[a-z]+$/.test(t.backend??'') && isAbsolute(t.socket??''),'terminal 欄位不對')
  const parent=w.parent ?? join(root,'worktrees')
  if(!existsSync(parent)) mkdirSync(parent,{mode:0o700})
  const own=[dirname(process.execPath),...(process.env.PATH??'').split(delimiter)].filter(isAbsolute)
  need(Array.isArray(c.seats) && c.seats.length,'至少一個席位')
  const seats=c.seats.map(s=>{
    need(keys(s,['id','name','vendor','command','path']) && ident(s.id) && text(s.name) && text(s.vendor),'席位欄位不對')
    need(s.id!==(p.owner??'owner') && s.id!=='owner','席位不能叫 owner')
    need(Array.isArray(s.command) && s.command.every(text) && isAbsolute(s.command[0]) && existsSync(s.command[0]),
      '席位 '+s.id+' 的 command 第一項要是存在的絕對路徑')
    return {...s,path:s.path ?? [...new Set(own)].join(delimiter)}
  })
  need(new Set(seats.map(s=>s.id)).size===seats.length,'席位 id 重複')
  return {project:{id:p.id,name:p.name??p.id,owner:p.owner??'owner',base:p.base??'HEAD',checks:p.checks,
    repo:dir(p.repo,'project.repo'),meta:dir(p.meta,'project.meta')},
    worktrees:{parent:dir(parent,'worktrees.parent'),max:w.max??5},
    terminal:{backend:t.backend,socket:t.socket},seats}
}

export async function startApp({root,port=0,web=WEB,clock=Date.now,backend}) {
  mkdirSync(root,{recursive:true,mode:0o700})
  root=realpathSync(root)
  const config=loadConfig(root), id=config.project.id
  if(!existsSync(join(root,'projects',id,'ledger.sqlite'))) initProject(root,id,config.project.owner)
  backend??=(await import('./terminal/'+config.terminal.backend+'.mjs')).open({socket:config.terminal.socket})
  const sessions=openSessions()
  let surface,records
  const host=await startHost({root,port,clock,ownerFiles:false,
    onAppend(p,event) {if(p===id) {records.putTime(event,clock());surface.changed()}},
    surface({engine,socket}) {
      const ledger=engine.local(id), spool=join(ledger.dir,'dispatch')
      mkdirSync(spool,{recursive:true,mode:0o700})
      records=openRecords(ledger.dir)
      surface=createSurface({config,ledger,socket,backend,records,sessions,web,clock,
        fleet:createDispatch({terminal:backend,spool})})
      return surface.handle
    }})
  const origin='http://127.0.0.1:'+host.address.port
  await surface.start(origin)
  return {socket:host.socket,origin,url:origin+'/#code='+sessions.code,
    async close() {surface.close();await host.close()}}
}

if(import.meta.main) {
  try {
    const [root,port='0',...rest]=process.argv.slice(2)
    if(!root || rest.length || !/^[0-9]+$/.test(port)) throw Error('usage: node core/app.mjs ROOT [PORT]')
    const app=await startApp({root:resolve(root),port:Number(port)})
    console.log(JSON.stringify({socket:app.socket,url:app.url}))
    const stop=()=>{app.close().catch(()=>{process.exitCode=1})}
    process.once('SIGINT',stop);process.once('SIGTERM',stop)
  } catch(e) {console.error(e.message);process.exitCode=1}
}
