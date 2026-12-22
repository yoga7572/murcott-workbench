import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { realpathSync,lstatSync } from 'node:fs'
import { ledgerFor } from '../ledger.mjs'
import { verifyDevice } from '../ledger-auth.mjs'
import { actions,id,keys,count,need,owner } from './protocol.mjs'

const endCodes=new Set(['REVOKED','EXPIRED','TIME','ROUNDS','UNITS','FAILURES','UNCERTAIN','POLICY','METER'])
// One live host per private project journal. No service/seat HTTP endpoint accepts
// an owner identity, a view, a notification, a clock, a meter or an action callback.
export function service({project,identity,ledgerDir,stateDir,clock=Date.now,plan,start,usageKnown}) {
  owner(identity,project)
  need(realpathSync(stateDir)===stateDir&&lstatSync(stateDir).isDirectory()&&
    (lstatSync(stateDir).mode&0o077)===0,'PRIVATE_STATE_REQUIRED')
  need(typeof plan==='function'&&start&&typeof start==='object'&&typeof usageKnown==='function','MISSING_ADAPTER')
  const api=ledgerFor(project,verifyDevice),actor=identity.actor
  const lease=new DatabaseSync(join(stateDir,'n8-lease.sqlite'))
  let db
  try {
    lease.exec('BEGIN EXCLUSIVE')
    db=new DatabaseSync(join(stateDir,'n8.sqlite'))
    db.exec("PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS binding(p TEXT,a TEXT,v INTEGER);"+
      "CREATE TABLE IF NOT EXISTS grants(m TEXT PRIMARY KEY,t TEXT,zero INTEGER,last INTEGER,reason TEXT,rounds INTEGER NOT NULL DEFAULT 0,units INTEGER NOT NULL DEFAULT 0,unknown INTEGER NOT NULL DEFAULT 0,failures INTEGER NOT NULL DEFAULT 0);"+
      "CREATE TABLE IF NOT EXISTS faults(plugin TEXT,code TEXT);"+
      "CREATE TABLE IF NOT EXISTS runs(m TEXT,e TEXT,cand TEXT,status TEXT,action TEXT,seat TEXT,line TEXT,proof TEXT,result TEXT,r INTEGER,u INTEGER,PRIMARY KEY(m,e));")
    const b=db.prepare('SELECT * FROM binding').all()
    if(!b.length)db.prepare('INSERT INTO binding VALUES(?,?,1)').run(project,actor)
    else need(b.length===1&&b[0].p===project&&b[0].a===actor&&b[0].v===1,'STATE_BINDING')
    // Ambiguous physical start is never replayed. Planning had no authority to start;
    // conservatively stop incomplete notifications as well.
    db.exec("BEGIN;UPDATE grants SET reason=coalesce(reason,'UNCERTAIN') WHERE m IN "+
      "(SELECT m FROM runs WHERE status IN ('queued','planning','started'));"+
      "UPDATE runs SET status=CASE WHEN status='started' THEN 'uncertain' ELSE 'not-started' END "+
      "WHERE status IN ('queued','planning','started');COMMIT")
  }catch(e){db?.close();lease.close();throw e}
  const sql=s=>db.prepare(s), get=m=>sql('SELECT * FROM grants WHERE m=?').get(m)
  const byId=(v,e)=>v.history.find(x=>x.command.id===e)
  const view=t=>api.show(ledgerDir,t,actor)
  const tails=new Map(),timers=new Map(),signals=new Map()
  let closing=false
  const now=()=>{const x=clock();need(count(x),'INVALID_CLOCK');return x}
  function stop(m,why) {
    need(endCodes.has(why));sql('UPDATE grants SET reason=?,last=max(last,?) WHERE m=? AND reason IS NULL').run(why,now(),m)
    clearTimeout(timers.get(m));timers.delete(m);signals.get(m)?.abort()
  }
  function scope(m,v) {
    const a=v.n2.mandates.find(x=>x.id===m),sig=byId(v,m)
    if(!(a?.active===true&&a.unsigned===false&&sig?.actor===actor&&sig.command.sig&&sig.unsigned===false)){
      stop(m,'REVOKED');return
    }
    const g=get(m),time=now()
    if(g.reason)return
    const fm=/^failures=([1-9][0-9]{0,2})$/.exec(a.stop)
    let why
    if(!fm)why='POLICY'
    else if(time<g.last)why='TIME' // a rollback cannot buy budget
    else if(time>=a.expiresAt)why='EXPIRED'
    else if(time-g.zero>=a.maxSeconds*1000)why='TIME'
    else if(g.rounds>=a.maxRounds)why='ROUNDS'
    else if(g.units>=a.maxUnits)why='UNITS'
    else if(g.failures>=Number(fm[1]))why='FAILURES'
    if(why){stop(m,why);return}
    sql('UPDATE grants SET last=? WHERE m=?').run(time,m)
    const deadline=Math.min(a.expiresAt,g.zero+a.maxSeconds*1000)
    clearTimeout(timers.get(m))
    const h=setTimeout(()=>{try{scope(m,view(g.t))}catch{stop(m,'UNCERTAIN')}},
      Math.min(Math.max(1,deadline-time),2147483647))
    h.unref();timers.set(m,h)
    return {a,g,deadline}
  }
  function match(v,m,e) {
    const grant=scope(m,v),row=byId(v,e),c=row?.command
    if(!grant||!c||row.obsolete||row.redacted||row.dispatchPredatesRule||byId(v,m).seq>=row.seq||
      c.kind!==grant.a.trigger||!id(c.cand)||!grant.a.lines.includes(row.line)||
      (c.kind==='receipt'&&c.work!=='DONE'))return
    const line=v.lines.find(x=>x.line===row.line)
    if(!line||line.voided||line.job!==c.job||line.generation!==c.gen||line.revision!==c.rev||
      line.candidate!==c.cand||line.seat!==row.actor)return
    return {...grant,c,row}
  }
  const setStatus=(m,e,s)=>sql('UPDATE runs SET status=? WHERE m=? AND e=?').run(s,m,e)
  function fault(m,e,s) {
    setStatus(m,e,s);sql('UPDATE grants SET failures=failures+1 WHERE m=?').run(m)
    scope(m,view(get(m).t))
  }
  async function handle(t,m,e) {
    let w=match(view(t),m,e)
    if(!w||closing)return setStatus(m,e,'not-started')
    setStatus(m,e,'planning')
    let proposal
    try{proposal=await plan({mandate:m,event:e,candidate:w.c.cand,line:w.row.line,
      actions:[...w.a.actions],seats:[...w.a.seats],lines:[...w.a.lines]})}
    catch{return fault(m,e,'plugin-error')}
    w=match(view(t),m,e)
    if(!w||closing)return setStatus(m,e,'not-started')
    if(keys(proposal,'decision')&&proposal.decision==='owner-required')return setStatus(m,e,'pending-owner')
    if(!keys(proposal,'kind','seat','line')||!actions.includes(proposal.kind)||
      !w.a.actions.includes(proposal.kind)||!w.a.seats.includes(proposal.seat)||
      !w.a.lines.includes(proposal.line)||proposal.seat===actor||
      (proposal.kind==='dispatch-review'&&proposal.seat===w.c.seat))
      return fault(m,e,'scope-denied')
    const {kind,seat,line}=proposal
    const startOne=Object.hasOwn(start,kind)?start[kind]:null
    if(typeof startOne!=='function')return fault(m,e,'not-connected')
    const metered=usageKnown(seat)
    if(typeof metered!=='boolean'){stop(m,'METER');return setStatus(m,e,'not-started')}
    w=match(view(t),m,e)
    if(!w||closing)return setStatus(m,e,'not-started')
    const caps={rounds:w.a.maxRounds-w.g.rounds,units:metered?w.a.maxUnits-w.g.units:null,deadline:w.deadline}
    const ctrl=new AbortController();signals.set(m,ctrl)
    // Durable claim BEFORE start. Only the addressed callback may launch; it must
    // synchronously admit with hard caps, never enqueue work for a future launch.
    sql("UPDATE runs SET status='started',action=?,seat=?,line=? WHERE m=? AND e=?").run(kind,seat,line,m,e)
    if(!match(view(t),m,e)||closing){signals.delete(m);return setStatus(m,e,'not-started')}
    let rec
    try{
      rec=await startOne({project,task:t,origin:'automatic',mandate:m,event:e,candidate:w.c.cand,
        sourceLine:w.row.line,line,seat,caps,signal:ctrl.signal,
        admit:()=>!closing&&!ctrl.signal.aborted&&!!match(view(t),m,e)})
    }catch{setStatus(m,e,'uncertain');stop(m,'UNCERTAIN');return}
    finally{signals.delete(m)}
    // Trusted Core/session evidence, not plugin-reported spend or estimates.
    if(!keys(rec,'rounds','units','outcome','evidence')||!count(rec.rounds)||rec.rounds>caps.rounds||
      !(metered?count(rec.units)&&rec.units<=caps.units:rec.units===null)||
      !['done','failed','blocked'].includes(rec.outcome)||!id(rec.evidence)){
      setStatus(m,e,'uncertain');stop(m,'METER');return
    }
    db.exec('BEGIN IMMEDIATE')
    try{
      sql('UPDATE runs SET status=?,proof=?,result=?,r=?,u=? WHERE m=? AND e=?')
        .run('reported',rec.evidence,rec.outcome,rec.rounds,rec.units,m,e)
      sql('UPDATE grants SET rounds=rounds+?,units=units+?,unknown=unknown+?,failures=CASE WHEN ? THEN 0 ELSE failures+1 END WHERE m=?')
        .run(rec.rounds,rec.units??0,Number(!metered),Number(rec.outcome==='done'),m)
      db.exec('COMMIT')
    }catch(e){db.exec('ROLLBACK');throw e}
    scope(m,view(t))
  }
  // Called only by the bound append wrappers on fresh COMMIT, never by replay,
  // scanner, SSE reconnect, untrusted webhook, plugin output or HTTP body.
  function inserted(t,e) {
    const v=view(t),row=byId(v,e);need(row,'MISSING_COMMIT');const c=row.command
    if(c.kind==='mandate'&&row.actor===actor&&row.unsigned===false&&c.sig){
      const tm=now();sql('INSERT OR IGNORE INTO grants(m,t,zero,last) VALUES(?,?,?,?)').run(e,t,tm,tm)
      scope(e,v);return
    }
    if(c.kind==='revoke'&&get(c.ref)){stop(c.ref,'REVOKED');return}
    if(c.kind!=='candidate'&&c.kind!=='receipt')return
    for(const {m} of sql('SELECT m FROM grants WHERE t=? AND reason IS NULL').all(t)){
      if(!match(v,m,e))continue
      if(!sql("INSERT OR IGNORE INTO runs(m,e,cand,status) VALUES(?,?,?,'queued')").run(m,e,c.cand).changes)continue
      const next=(tails.get(m)??Promise.resolve()).then(()=>handle(t,m,e)).catch(()=>{
        stop(m,'UNCERTAIN');setStatus(m,e,'uncertain')
      }).finally(()=>{if(tails.get(m)===next)tails.delete(m)})
      tails.set(m,next)
    }
  }
  function commit(fn,args,c) {
    need(!closing&&args[0]===ledgerDir,'WRONG_PROJECT_DIR')
    const r=fn(...args)
    if(r.inserted)inserted(c.task,c.id)
    return r
  }
  const apiWithHooks={...api,append:(...a)=>commit(api.append,a,a[2]),
    appendAssigned:(...a)=>commit(api.appendAssigned,a,a[3])}
  // Re-arm time limits only. Never consume stored events on startup.
  for(const {m,t} of sql('SELECT m,t FROM grants WHERE reason IS NULL').all())scope(m,view(t))
  function report(i,m) {
    owner(i,project);need(i.actor===actor&&id(m),'OWNER_BINDING_REQUIRED')
    const g=get(m);need(g,'NO_TRACKED_MANDATE')
    scope(m,view(g.t));const latest=get(m)
    const runs=sql('SELECT e AS event,cand AS candidate,status,action,seat,line,proof AS evidence,result,r AS rounds,u AS units FROM runs WHERE m=? ORDER BY rowid').all(m)
    return {version:1,project,task:g.t,mandate:m,origin:'automatic',reason:latest.reason,
      elapsedMs:latest.last-g.zero,rounds:latest.rounds,knownUnits:latest.units,unmeteredActions:latest.unknown,
      unaccounted:runs.some(x=>['started','uncertain'].includes(x.status)),runs,
      pendingOwner:runs.filter(x=>x.status==='pending-owner').map(x=>x.event)}
  }
  async function drain(){while(tails.size)await Promise.all([...tails.values()])}
  async function close(){closing=true;for(const c of signals.values())c.abort();await drain()
    for(const h of timers.values())clearTimeout(h);db.close();lease.close()}
  function recordFault(x){
    need(keys(x,'project','plugin','code')&&x.project===project&&id(x.plugin)&&
      ['PLUGIN_START','PLUGIN_TIMEOUT','PLUGIN_PIPE','PLUGIN_LIMIT','PLUGIN_EXIT','PLUGIN_PROTOCOL'].includes(x.code))
    sql('INSERT INTO faults VALUES(?,?)').run(x.plugin,x.code)
  }
  function queues(i){owner(i,project);need(i.actor===actor)
    return {decision:sql("SELECT g.t AS task,r.e AS ref,r.m AS mandate,'pending-owner' AS status FROM runs r JOIN grants g ON g.m=r.m WHERE r.status='pending-owner' ORDER BY r.rowid").all(),
      anomalies:sql('SELECT plugin,code FROM faults ORDER BY rowid').all()}}
  return Object.freeze({project,actor,api:apiWithHooks,report,queues,recordFault,drain,close})
}
