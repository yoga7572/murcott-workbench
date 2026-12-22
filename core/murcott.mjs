#!/usr/bin/env node
import http from 'node:http'
import { lstatSync,readFileSync,realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ENV_PREFIX,PRODUCT_COMMAND } from '../mods/workbench/product.mjs'

export function request(socket,token,method,path,body) {
  if(!socket || !token) throw Error('socket and credential required')
  return new Promise((yes,no)=>{
    const req=http.request({socketPath:socket,path,method,agent:false,headers:{
      Authorization:'Bearer '+token,...(body===undefined?{}:{'Content-Type':'application/json'})}},res=>{
      const chunks=[]
      res.on('error',no);res.on('data',c=>chunks.push(c))
      res.on('end',()=>{
        try {
          const v=JSON.parse(Buffer.concat(chunks).toString('utf8'))
          if(res.headers['x-murcott-protocol']!=='1' || v.protocol!==1) throw Error('unsupported host response')
          if(res.statusCode!==200) throw Error(res.statusCode+' '+v.error)
          yes(v)
        } catch(err) { no(err) }
      })
    })
    req.on('error',err=>no(['ENOENT','ECONNREFUSED'].includes(err.code) ?
      Error('host unavailable; trusted owner must start: node core/host.mjs serve ROOT') : err))
    req.end(body===undefined?undefined:JSON.stringify(body))
  })
}
const idOK=s=>typeof s==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(s) && s!=='.' && s!=='..'
const need=(v,msg)=>{if(!v)throw Error(msg)}
// Do not pass the host token into Git, or let the checkout's config run a monitor.
const git=(env,...args)=>execFileSync('git',['-c','core.fsmonitor=false',...args],{encoding:'utf8',
  env:{PATH:env.PATH,HOME:env.HOME,GIT_CONFIG_NOSYSTEM:'1',GIT_OPTIONAL_LOCKS:'0'}})
function head(env) {
  const cand=git(env,'rev-parse','--verify','HEAD^{commit}').trim()
  need(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(cand),'invalid Git HEAD')
  return cand
}
// A DONE receipt vouches for one commit. Another commit is refused; uncommitted
// changes are labeled (R19), so the evidence is never read as the clean commit's.
function doneText(env,cand,output) {
  const now=head(env)
  need(now===cand,'receipt refused: this checkout is at '+now+', but the delivered candidate is '+cand+
    '. Return to the candidate, or report --blocked and ask the owner for a new dispatch')
  const link=join(git(env,'rev-parse','--show-toplevel').replace(/\n$/,''),'.meta')
  const changed=git(env,'status','--porcelain=v1','-z','--untracked-files=all').split('\0').filter(x=>x &&
    !(x==='?? .meta' && lstatSync(link).isSymbolicLink())) // the dispatcher's own link
  return changed.length ? 'Uncommitted changes:\n'+changed.slice(0,10).join('\n')+'\n\n'+output : output
}
const usage=PRODUCT_COMMAND+' packet | get ID | search WORDS | original ID REF | original-search REF WORDS | candidate NOTE | receipt --done|--blocked (output on stdin) | counter TEXT | ask TEXT | say TEXT | reply ID TEXT | event (JSON stdin) | deliver ID (JSON stdin)'
export async function main(args,env=process.env) {
  const val=k=>env[ENV_PREFIX+'_'+k]
  const socket=val('SOCKET'), token=val('TOKEN'), project=val('PROJECT')
  need(socket && token && idOK(project),'explicit socket, project and credential required')
  const base='/v1/projects/'+encodeURIComponent(project)
  const call=(method,path,b)=>request(socket,token,method,path,b)
  const get=s=>call('GET',base+s)
  const stdin=()=>new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(0))
  const [op,...tail]=args
  if(op==='packet' && !tail.length) return (await get('/packet')).text
  if(op==='get' && tail.length===1 && idOK(tail[0])) return get('/events/'+encodeURIComponent(tail[0]))
  if(op==='search' && tail.length) return get('/search?q='+encodeURIComponent(tail.join(' '))+
    (val('TASK')?'&scope='+encodeURIComponent(val('TASK')):''))
  if(op==='original' || op==='original-search') {
    const task=val('TASK'), ref=op==='original'?tail[1]:tail[0]
    need(idOK(task) && idOK(ref) && (op==='original'?tail.length===2 && idOK(tail[0]):tail.length>=2),usage)
    const bound='?scope='+encodeURIComponent(task)+'&ref='+encodeURIComponent(ref)
    if(op==='original') return get('/originals/'+encodeURIComponent(tail[0])+bound)
    return get('/originals'+bound+'&q='+encodeURIComponent(tail.slice(1).join(' ')))
  }
  if(op==='event' && !tail.length) return call('POST',base+'/events',JSON.parse(stdin()))
  if(op==='deliver' && tail.length===1 && idOK(tail[0]))
    return call('POST','/v1/dispatches/'+encodeURIComponent(tail[0])+'/deliver',JSON.parse(stdin()))
  need(['candidate','receipt','counter','ask','say','reply'].includes(op),usage)
  const {context:c}=await get('/packet')
  need(idOK(val('TASK')) && val('TASK')===c.task,'task binding mismatch')
  const id=val('EVENT_ID')??randomUUID(), common={task:c.task,id}
  const tuple={seat:c.seat,rev:c.rev,gen:c.gen,job:c.job}, text=tail.join(' ')
  let cmd
  if(op==='say') {
    need(text.trim(),usage)
    cmd=c.job ? {kind:'say',scope:'main',text} : {kind:'reply',ref:c.ref,text}
  } else if(op==='ask') {
    need(text.trim(),usage);cmd={kind:'ask',ref:c.ref,text}
  } else if(op==='reply') {
    need(tail.length>=2 && tail[0]===c.ref,usage);cmd={kind:'reply',ref:tail[0],text:tail.slice(1).join(' ')}
  } else {
    need(c.job,'dispatch credential required')
    if(op==='candidate') {
      need(text.trim(),usage)
      const cand=head(env)
      cmd={kind:'candidate',...tuple,cand,ref:c.ref,text}
    } else {
      need(c.cand || op==='receipt' && tail[0]==='--blocked','no current candidate')
      if(op==='counter') { need(text.trim(),usage);cmd={kind:'counter',...tuple,cand:c.cand,ref:c.ref,text} }
      else {
        need(tail.length===1 && ['--done','--blocked'].includes(tail[0]),usage)
        let output=stdin();need(output.trim(),'receipt requires evidence on stdin')
        // A reviewer reads an export of its target commit, which has no Git checkout.
        if(tail[0]==='--done' && (await get('/events/'+encodeURIComponent(c.ref))).event.command.role==='dev')
          output=doneText(env,c.cand,output)
        cmd={kind:'receipt',...tuple,...(c.cand?{cand:c.cand}:{}),work:tail[0]==='--done'?'DONE':'BLOCKED',text:output}
      }
    }
  }
  return call('POST',base+'/events',{...common,...cmd})
}
// Node 24 point releases without import.meta.main need a canonical path check.
const isMain=import.meta.main ?? (()=>{
  if(!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))
  } catch { return false }
})()
if(isMain) {
  try { const r=await main(process.argv.slice(2));process.stdout.write(typeof r==='string'?r:JSON.stringify(r)+'\n') }
  catch(err) { console.error(err.message);process.exitCode=1 }
}
