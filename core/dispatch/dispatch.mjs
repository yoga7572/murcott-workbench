import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { request } from '../murcott.mjs'
import { ENV_PREFIX as E } from '../../mods/workbench/product.mjs'
import { privateDir, digest, inspectCandidate, claimWriter } from './workspace.mjs'

import { facts,same,runAttempt } from './session.mjs'

const ok=(v,m)=>{if(!v)throw Error(m)}
const id=s=>typeof s==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(s) && s!=='.' && s!=='..'
const safePath=s=>typeof s==='string' && isAbsolute(s) && s.length<=700 && !/[\x00-\x1f\x7f]/.test(s)
const k=(p,t,r,s)=>JSON.stringify([p,t,r,s])
const envKey=s=>E+'_'+s
function checkIdentity(i) {ok(i && [i.project,i.task,i.actor].every(id),'bound host identity required')}
function publicState(a) {
  return structuredClone({project:a.r.project,task:a.r.task,ref:a.r.ref,line:a.r.line,
    gen:a.r.gen,rev:a.r.rev,job:a.r.job,seat:a.r.seat,role:a.r.tree.role,machine:a.r.machine,
    terminal:a.address,terminalCreated:!!a.address,cliStarted:a.cli,delivered:a.delivered,
    turnEnded:a.ended,turnOK:a.ended && a.turnStatus==='done' && !a.turnFault,turnStatus:a.turnStatus,waitObservation:a.observed??null,receipt:a.receipt,fault:a.fault,health:a.health,
    stage:a.receipt?'已回执':a.fault?'执行异常':a.ended?'回合结束未回执':a.delivered?'已送达':a.cli?'CLI 已启动':a.address?'终端已建立':'待派发',
    packet:a.packet && {machine:a.r.machine,path:a.visible,bytes:a.count,digest:a.sha},
    canDispatch:false}) // this one-shot terminal is never a target for another job
}
async function current(r,env) {
  const base='/v1/projects/'+encodeURIComponent(r.project)
  const get=s=>request(env[envKey('SOCKET')],env[envKey('TOKEN')],'GET',base+s)
  const [{context:c},{event:e}]=await Promise.all([get('/packet'),get('/events/'+encodeURIComponent(r.ref))])
  const d=e?.command
  ok(c && d?.kind==='dispatch' && !e.obsolete && !e.redacted && e.actor===r.owner &&
    d.id===r.ref && d.role===r.tree.role && c.ref===r.ref &&
    ['task','seat','job','line','gen','rev'].every(key=>c[key]===r[key] && d[key]===r[key]),
    'inactive or mismatched N3 dispatch')
}
// routes and input lease come ONLY from trusted workspace bootstrap, never HTTP body/packet.
// Core has no draft bit. lease() must exclude human, competing and pending writes until release.
export function createDispatch({core,routes,lease,live=current,bindWriter=claimWriter}) {
  ok(typeof core?.call==='function' && Array.isArray(routes) && typeof lease==='function','missing trusted bindings')
  const plans=new Map(),attempts=new Map(),writers=new Set()
  for(const input of routes) {
    const r=structuredClone(input)
    ok([r.project,r.task,r.ref,r.seat,r.owner,r.line,r.job,r.machine].every(id) &&
      r.seat!==r.owner && [r.rev,r.gen].every(x=>Number.isSafeInteger(x)&&x>0) &&
      ['dev','review'].includes(r.tree?.role) && safePath(r.tree.cwd) && safePath(r.spool) &&
      safePath(r.visibleSpool) && (!r.bin || safePath(r.bin)) && Array.isArray(r.argv) && safePath(r.argv[0]) &&
      r.argv.every(s=>typeof s==='string' && s.length && !s.includes('\0')) &&
      typeof r.foreground==='string' && r.foreground.length && Array.isArray(r.foregroundArgv) &&
      r.foregroundArgv.length && r.foregroundArgv.every(s=>typeof s==='string' && s.length) &&
      typeof r.path==='string' && r.path.split(':').every(safePath) &&
      Number.isFinite(r.timeout) && r.timeout>0 && r.timeout<=3600,'invalid deployment route')
    if(r.machine==='local') ok(r.spool===r.visibleSpool,'wrong local spool')
    else ok(/^[A-Za-z0-9_-]+$/.test(r.machine) && r.sharedMountVerified===true && safePath(r.bin),'remote mapping not verified')
    privateDir(r.spool)
    if(r.tree.role==='dev') {
      const key=JSON.stringify([r.machine,r.tree.cwd])
      ok(!writers.has(key),'duplicate worktree writer');writers.add(key)
    }
    const key=k(r.project,r.task,r.ref,r.seat)
    ok(!plans.has(key),'duplicate dispatch route');plans.set(key,r)
  }
  const lookup=(identity,ref,seat)=>{
    checkIdentity(identity)
    const key=k(identity.project,identity.task,ref,seat),r=plans.get(key)
    ok(r && r.owner===identity.actor,'unbound dispatch')
    return {r,key,a:attempts.get(key)}
  }
  const get=a=>core.call('terminal.get',{terminal:a.address})
  // Owner-side entry. Never trust prose to select a machine, CLI, checkout, branch or base.
  function handoff(identity,ref,seat,packet,{socket,token}={}) {
    const {r}=lookup(identity,ref,seat)
    ok(safePath(socket) && typeof token==='string' && token.length && packet &&
      (!Object.hasOwn(packet,'worktree') || packet.worktree===r.tree.cwd) &&
      (!Object.hasOwn(packet,'base') || packet.base===r.tree.base),'owner handoff mismatch')
    return request(socket,token,'POST','/v1/dispatches/'+encodeURIComponent(ref)+'/deliver',
      {project:r.project,task:r.task,seat,packet:{...packet,worktree:r.tree.cwd,base:r.tree.base}})
  }
  function deliver({identity,ref,seat,bytes,env}={}) {
    const {r,key,a}=lookup(identity,ref,seat)
    ok(!a && Buffer.isBuffer(bytes) && bytes.length>0 && bytes.length<=262144,'duplicate or invalid packet')
    ok(env && Object.keys(env).sort().join()===['PROJECT','SOCKET','TASK','TOKEN'].map(envKey).sort().join() &&
      env[envKey('PROJECT')]===r.project && env[envKey('TASK')]===r.task &&
      safePath(env[envKey('SOCKET')]) && typeof env[envKey('TOKEN')]==='string' && env[envKey('TOKEN')].length>0,
      'invalid seat environment')
    const state={r,nonce:randomUUID(),address:null,created:null,cli:false,delivered:false,ended:false,
      turnStatus:null,health:'preparing',receipt:null,fault:null,wait:null}
    attempts.set(key,state)
    // Durable exclusive tombstone and seat-addressed byte handoff BEFORE first async boundary.
    // Crash/restart is intentionally not a reason to send again.
    try {
      privateDir(r.spool)
      if(r.machine==='local' && r.tree.role==='dev') bindWriter(r.tree,key)
      const leaf=digest(Buffer.from(key)), dir=join(r.spool,leaf)
      mkdirSync(dir,{mode:0o700})
      writeFileSync(join(dir,'assignment.json'),JSON.stringify({version:1,project:r.project,task:r.task,
        ref:r.ref,line:r.line,job:r.job,rev:r.rev,gen:r.gen,seat:r.seat,machine:r.machine,
        role:r.tree.role,repo:r.tree.repo??null,worktree:r.tree.cwd,branch:r.tree.branch,
        base:r.tree.base})+'\n',{flag:'wx',mode:0o600,flush:true})
      const path=join(dir,'packet.md')
      writeFileSync(path,bytes,{flag:'wx',mode:0o600,flush:true})
      const accepted=readFileSync(path);ok(accepted.equals(bytes),'packet readback mismatch')
      Object.assign(state,{packet:path,visible:join(r.visibleSpool,leaf,'packet.md'),count:accepted.length,sha:digest(accepted)})
      return runAttempt(core,state,{...env},live,lease)
    } catch {state.fault='packet_unconfirmed';state.health='exception';throw Error('packet not confirmed')}
  }
  function find(i,ref,seat){const {a}=lookup(i,ref,seat);ok(a,'no attempt');return a}
  async function refresh(i,ref,seat) {
    const a=find(i,ref,seat)
    if(a.address)try{
      const t=await get(a)
      if(!same(t,a) || t.state!=='live' || !facts(t,a.r)) {
        a.health=t?.state==='finished'?'exited':'wrong_foreground';a.fault='execution_exception'
      }
    } catch {a.health='unreachable';a.fault='execution_exception'}
    return publicState(a)
  }
  // getEvent is the trusted, owner-authenticated N3 GET events/ID, not a client-supplied receipt.
  async function receipt(i,ref,seat,eventId,getEvent) {
    const a=find(i,ref,seat),r=a.r
    ok(id(eventId) && typeof getEvent==='function','ledger reader required')
    const {event:e}=await getEvent(i,eventId),c=e?.command
    ok(e && !e.redacted && !e.obsolete && e.actor===r.seat && c?.id===eventId && c.kind==='receipt' &&
      ['task','seat','job','rev','gen'].every(n=>c[n]===r[n]) && ['DONE','BLOCKED'].includes(c.work) &&
      typeof c.text==='string' && c.text.trim() && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(c.cand),'late or unrelated receipt')
    a.receipt={id:eventId,work:c.work,candidate:c.cand,machine:r.machine}
    return publicState(a)
  }
  return {deliver,handoff,refresh,receipt,status:(i,ref,seat)=>publicState(find(i,ref,seat)),
    async settled(i,ref,seat){const a=find(i,ref,seat);await a.wait;return publicState(a)},
    inspect(i,ref,seat,commit){const r=lookup(i,ref,seat).r
      ok(r.tree.role==='dev' && r.machine==='local','inspect on the owning machine')
      return {...inspectCandidate(r.tree,commit),machine:r.machine}}
  }
}
