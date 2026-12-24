import { existsSync,mkdirSync,readFileSync,realpathSync } from 'node:fs'
import { delimiter,dirname,isAbsolute,join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { keys,initProject,object } from './host-store.mjs'
import { after as wait } from './after.mjs'
import { startHost } from './host.mjs'
import { ident } from './ledger-auth.mjs'
import { createDispatch } from './dispatch/dispatch.mjs'
import { openRecycle } from './dispatch/recycle.mjs'
import { openRecords } from './ui/store.mjs'
import { openSessions } from './ui/session.mjs'
import { createSurface } from './ui/surface.mjs'
import { createActivity,sessionHomes } from './ui/activity.mjs'

const WEB=fileURLToPath(new URL('../web',import.meta.url))
const need=(ok,why)=>{if(!ok) throw Error('app.json: '+why)}
const text=s=>typeof s==='string' && s.trim().length>0
const dir=(p,why)=>{need(text(p) && isAbsolute(p) && existsSync(p),why+' must be an existing absolute path');return realpathSync(p)}

// Everything here is chosen by the person who starts the host. It never holds a
// credential: seats use the login their native CLI already has.
export function loadConfig(root) {
  const file=join(root,'app.json')
  need(existsSync(file),'not found at '+file+'; see docs/app.example.json')
  const c=JSON.parse(readFileSync(file,'utf8'))
  need(keys(c,['project','worktrees','terminal','seats','checks']) && object(c.project) && object(c.terminal),'unexpected or missing fields')
  const p=c.project, w=c.worktrees??{}, t=c.terminal, k=c.checks??{}
  need(keys(p,['id','name','owner','repo','base','meta','checks']) && ident(p.id),'invalid project')
  need(ident(p.owner??'owner'),'invalid project.owner')
  need(Array.isArray(p.checks) && p.checks.length && p.checks.length<=64 && p.checks.every(text),'project.checks needs 1 to 64 commands')
  need(keys(k,['auto','seconds']) && (k.auto===undefined || typeof k.auto==='boolean') &&
    (k.seconds===undefined || Number.isSafeInteger(k.seconds) && k.seconds>0 && k.seconds<=86400),'invalid checks')
  need(p.base===undefined || /^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(p.base),'invalid project.base')
  need(keys(w,['parent','max']) && (w.max===undefined || Number.isSafeInteger(w.max) && w.max>0),'invalid worktrees')
  need(/^[a-z]+$/.test(t.backend??''),'invalid terminal')
  let terminal
  if(t.backend==='orca') {
    need(keys(t,['backend','socket','bin','userData','home']) &&
      (t.bin===undefined || t.bin==='orca' || text(t.bin) && isAbsolute(t.bin)) &&
      (t.socket===undefined || isAbsolute(t.socket)),'invalid Orca terminal')
    const userData=dir(t.userData,'terminal.userData'),home=dir(t.home,'terminal.home')
    terminal={backend:t.backend,socket:t.socket??userData,bin:t.bin??'orca',userData,home}
  } else {
    need(keys(t,['backend','socket']) && isAbsolute(t.socket??''),'invalid terminal')
    terminal={backend:t.backend,socket:t.socket}
  }
  const parent=w.parent ?? join(root,'worktrees')
  if(!existsSync(parent)) mkdirSync(parent,{recursive:true,mode:0o700})
  const own=[...new Set([dirname(process.execPath),...(process.env.PATH??'').split(delimiter)].filter(isAbsolute))].join(delimiter)
  need(Array.isArray(c.seats) && c.seats.length,'at least one seat is required')
  const seats=c.seats.map(s=>{
    need(keys(s,['id','name','vendor','command','path']) && ident(s.id) && text(s.name) && text(s.vendor),'invalid seat')
    need(s.id!==(p.owner??'owner') && s.id!=='owner','a seat cannot be the owner')
    need(Array.isArray(s.command) && s.command.every(text) && isAbsolute(s.command[0]),
      'seat '+s.id+': command must start with an absolute path') // a missing program is shown on the page
    return {...s,path:s.path ?? own}
  })
  need(new Set(seats.map(s=>s.id)).size===seats.length,'duplicate seat id')
  return {project:{id:p.id,name:p.name??p.id,owner:p.owner??'owner',base:p.base??'HEAD',checks:p.checks,
    repo:dir(p.repo,'project.repo'),meta:dir(p.meta,'project.meta')},
    worktrees:{parent:dir(parent,'worktrees.parent'),max:w.max??5},
    terminal,seats,
    checks:{auto:k.auto??true,seconds:k.seconds??600,path:own}}
}

export async function startApp({root,port=0,web=WEB,clock=Date.now,after=wait,backend,homes=sessionHomes()}) {
  mkdirSync(root,{recursive:true,mode:0o700})
  root=realpathSync(root)
  const config=loadConfig(root), id=config.project.id
  if(!existsSync(join(root,'projects',id,'ledger.sqlite'))) initProject(root,id,config.project.owner)
  backend??=(await import('./terminal/'+config.terminal.backend+'.mjs')).open(config.terminal.backend==='orca' ? {...config.terminal,spool:join(root,'orca-launch')} : {socket:config.terminal.socket})
  const sessions=openSessions({clock})
  const recycle=openRecycle(join(root,'recycle'),{clock,changed:()=>surface?.changed()})
  let surface,records
  const host=await startHost({root,port,clock,ownerFiles:false,
    onAppend(p,event) {if(p===id) {records.putTime(event,clock());surface.changed()}},
    surface({engine,socket}) {
      const ledger=engine.local(id), spool=join(ledger.dir,'dispatch')
      mkdirSync(spool,{recursive:true,mode:0o700})
      records=openRecords(ledger.dir)
      surface=createSurface({config,ledger,socket,backend,records,recycle,sessions,web,clock,after,
        activity:createActivity({homes,clock}),fleet:createDispatch({terminal:backend,spool})})
      return surface.handle
    }})
  const origin='http://127.0.0.1:'+host.address.port
  await surface.start(origin)
  return {socket:host.socket,origin,url:origin+'/#code='+sessions.code,
    async close() {await surface.close();await host.close()}}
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
