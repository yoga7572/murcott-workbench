import { mkdirSync, writeFileSync, renameSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { brief, search } from './room.mjs'
import { PROTOCOL } from './ledger.mjs'
import { keyOK, keys, check, object, hash, secret } from './host-store.mjs'
import { packetParts, packetSpec } from './host-packet.mjs'
import { ENV_PREFIX } from '../mods/workbench/product.mjs'

export const HOST_VERSION=1
const LIMIT=100
const page=(total,hits)=>({hits,total,shown:hits.length,truncated:total>hits.length})
const sayDigest=(actor,c)=>hash(JSON.stringify([actor,c.task,c.id,c.scope,c.text]))
export function engine(store,{adapters={},clock=Date.now,onAppend=()=>{}}={}) {
  const {db,projects,owners}=store
  const sql=s=>db.prepare(s)
  function view(p,t,actor) {
    const k=JSON.stringify([t,actor])
    if(!p.cache.has(k)) {
      if(p.cache.size>=128) p.cache.clear()
      p.cache.set(k,p.api.show(p.dir,t,actor))
    }
    return p.cache.get(k)
  }
  function deny(a,status=403) {
    if(a && a.k!=='owner')
      sql('INSERT INTO denials VALUES (?,?,?)').run(a.p,a.task,a.actor)
    check(false,status,'credential out of scope')
  }
  function auth(token,writing=false) {
    check(typeof token==='string' && /^[A-Za-z0-9_-]{43}$/.test(token),401,'credential required')
    const digest=hash(token), a=owners.get(digest)
    if(a) return a
    const w=sql('SELECT * FROM wakes WHERE digest=?').get(digest)
    check(w,401,'unknown credential')
    w.actor=w.seat
    return live(w,writing)
  }
  function live(w,writing=false) {
    if(w.k==='owner') return w
    const p=projects.get(w.p)
    const own=view(p,w.task,p.owner), self=view(p,w.task,w.seat)
    const seen=self.history.find(e=>e.command.id===w.ref && !e.redacted)
    const line=own.lines.find(l=>l.job===w.job)
    if(!seen || (w.k==='discussion' ? clock()>=w.expires :
      !line || line.seat!==w.seat || line.voided || line.receipt || seen.command.kind!=='dispatch')) {
      if(writing) deny(w)
      check(false,403,'inactive credential')
    }
    return w
  }
  function needOwner(a) { if(a.k!=='owner') deny(a) }
  function scope(a,p,t=null) {
    if(a.p!==p || (t!==null && a.k!=='owner' && a.task!==t)) deny(a)
  }
  function taskIds(p,a) { return a.k==='owner' ? [...p.tasks] : [a.task] }
  function parts(p,a) {
    const own=view(p,a.task,p.owner)
    const closed=own.n2.flags.filter(f=>f.status==='done').map(f=>f.ref)
    return packetParts({owner:p.owner,closed},view(p,a.task,a.actor??a.seat),a)
  }
  function scopedView(p,t,a) {
    scope(a,p.id,t)
    const v=view(p,t,a.actor)
    const ids=a.k==='discussion' ? parts(p,a).ids : null
    const history=ids ? v.history.filter(e=>ids.has(e.command.id) ||
      (e.actor===a.actor && e.command.ref===a.ref && ['reply','ask'].includes(e.command.kind))) : v.history
    const map=new Map(sql('SELECT * FROM assigned_speech WHERE p=? AND task=?').all(p.id,t).map(r=>[r.id,r]))
    if(!map.size) return ids ? {...v,history} : v
    const current=new Map(v.lines.map(l=>[l.job,l]))
    return {...v,history:history.map(e=>{
      const c=e.command, row=c.kind==='say' && !e.redacted && map.get(c.id)
      if(!row || row.actor!==e.actor || row.digest!==sayDigest(e.actor,c)) return e
      const job=current.get(row.job)
      return {...e,job:row.job,line:row.line,dispatchRevision:row.rev,dispatchPredatesRule:row.rev<v.revision,
        obsolete:!job || job.voided,dispatchGeneration:row.gen,assignment:{project:p.id,task:t,line:row.line,job:row.job,seat:e.actor}}
    })}
  }
  function assignedSay(p,a,c,d) {
    // N2 say has no ref/dispatch tuple. Bind the immutable event before
    // appending it; project the binding only over a matching visible N2 event.
    if(!keys(c,['id','task','kind','scope','text']) || !['main','aside'].includes(c.scope) ||
      typeof c.text!=='string' || !c.text.trim() || !d) deny(a)
    const digest=sayDigest(a.actor,c)
    const old=sql('SELECT * FROM assigned_speech WHERE p=? AND id=?').get(p.id,c.id)
    if(old) check(old.task===c.task && old.actor===a.actor && old.job===a.job &&
      old.line===d.line && old.rev===d.rev && old.gen===d.gen && old.digest===digest,
      409,'speech id conflict')
    else {
      check(!view(p,c.task,p.owner).history.some(e=>e.command.id===c.id),409,'speech id already used')
      sql('INSERT INTO assigned_speech VALUES (?,?,?,?,?,?,?,?,?)')
        .run(p.id,c.id,c.task,a.actor,d.line,a.job,d.rev,d.gen,digest)
    }
    try { return p.api.append(p.dir,a.actor,c) }
    catch(err) {
      // Do not erase provenance if SQLite acknowledged a commit before a
      // later I/O failure, or if we cannot determine the outcome.
      if(!old) try {
        if(!p.api.show(p.dir,c.task,p.owner).history.some(e=>e.command.id===c.id))
          sql('DELETE FROM assigned_speech WHERE p=? AND id=?').run(p.id,c.id)
      } catch {}
      p.cache.clear()
      throw err
    }
  }
  function rows(p,a) {
    return taskIds(p,a).flatMap(t=>scopedView(p,t,a).history)
      .sort((x,y)=>x.seq-y.seq)
  }
  function metrics(p,t,a) {
    return sql('SELECT k,ref,seat,status,bytes FROM wakes WHERE p=? AND task=? ORDER BY rowid')
      .all(p.id,t).filter(x=>a.k==='owner' || x.ref===a.ref && x.seat===a.actor)
  }
  function summary(p,t,a) {
    const v=scopedView(p,t,a)
    return a.k==='discussion' ? {task:t,message:a.ref,wakes:metrics(p,t,a)} :
      {...brief(v,a.actor),wakes:metrics(p,t,a)}
  }
  function append(p,a,c) {
    if(!object(c) || !keyOK(c.id) || !keyOK(c.task)) deny(a,400)
    scope(a,p.id,c.task)
    if(['actor','viewer','assignment','binding','token','project'].some(k=>Object.hasOwn(c,k))) deny(a)
    if(a.k==='owner') {
      check(c.kind!=='dispatch' || c.seat!==p.owner)
      const r=p.api.append(p.dir,a.actor,c); p.tasks.add(c.task); p.cache.clear()
      if(r.inserted) onAppend(p.id,c.id)
      return r
    }
    const v=scopedView(p,c.task,a)
    const ref=id=>v.history.find(e=>e.command.id===id && !e.redacted)
    if(Object.hasOwn(c,'ref') && !ref(c.ref)) deny(a)
    let r
    if(['ask','reply'].includes(c.kind)) {
      if(!keys(c,['id','task','kind','ref','text']) || c.ref!==a.ref) deny(a)
      r=p.api.append(p.dir,a.actor,c)
    } else if(a.k==='job' && c.kind==='say') {
      r=assignedSay(p,a,c,ref(a.ref)?.command)
    } else {
      if(a.k!=='job' || !['candidate','receipt','counter','comment'].includes(c.kind)) deny(a)
      const d=ref(a.ref)?.command
      if(!d || c.seat!==a.actor || c.job!==a.job || c.gen!==d.gen || c.rev!==d.rev) deny(a)
      const binding={project:p.id,task:a.task,line:d.line,job:a.job,seat:a.actor}
      r=p.api.appendAssigned(p.dir,a.actor,binding,c)
    }
    p.cache.clear()
    if(r.inserted) onAppend(p.id,c.id)
    return r
  }

  // A wake is the seat's one credential for one dispatch or discussion message.
  // 'issued' holds a credential whose packet has not been sent. Only a send that
  // may have reached the seat moves it to 'unknown', which is never retried.
  const WHERE=' WHERE p=? AND task=? AND k=? AND ref=? AND seat=?'
  const wakeOf=(p,w)=>sql('SELECT * FROM wakes'+WHERE).get(p.id,w.task,w.k,w.ref,w.seat)
  const mark=(p,w,status,bytes=null)=>sql('UPDATE wakes SET status=?,bytes=?'+WHERE)
    .run(status,bytes,p.id,w.task,w.k,w.ref,w.seat)
  function addressed(p,id,task,seat,packet) {
    check(keyOK(task) && keyOK(seat) && seat!==p.owner)
    const row=view(p,task,seat).history.find(e=>e.command.id===id && !e.redacted)
    check(row,404,'not available to recipient')
    const c=row.command, job=c.kind==='dispatch'
    check(job ? seat===c.seat && row.actor===p.owner : ['say','reply','ask'].includes(c.kind),403)
    const data=packetSpec(packet,!job)
    if(!job) check(data.message===id)
    return {k:job?'job':'discussion',ref:id,task,seat,job:job?c.job:null,spec:JSON.stringify(data)}
  }
  function liveJob(p,w) {
    const line=view(p,w.task,p.owner).lines.find(l=>l.job===w.job)
    check(line && !line.voided && !line.receipt,409,'inactive dispatch','replaced')
  }
  function render(p,w) {
    const rendered=parts(p,w).text, packet=Buffer.from(rendered,'utf8')
    check(packet.toString('utf8')===rendered,400,'packet contains invalid Unicode')
    check(packet.length<=256*1024,413,'packet too large; narrow open evidence explicitly','packet_too_large')
    return packet
  }
  function issue(p,w,status,socket) {
    const token=secret()
    sql(`INSERT INTO wakes(p,task,k,seat,ref,job,spec,digest,expires,status,bytes) VALUES (?,?,?,?,?,?,?,?,?,?,NULL)
      ON CONFLICT(p,task,k,ref,seat) DO UPDATE SET spec=excluded.spec,digest=excluded.digest,
        expires=excluded.expires,status=excluded.status,bytes=NULL`)
      .run(p.id,w.task,w.k,w.seat,w.ref,w.job,w.spec,hash(token),w.job?null:clock()+300000,status)
    return Object.fromEntries(Object.entries({TOKEN:token,SOCKET:socket,PROJECT:p.id,TASK:w.task})
      .map(([key,val])=>[ENV_PREFIX+'_'+key,val]))
  }

  // Invoke the addressed handoff while authorization is current (no await).
  // The destination's acknowledgment may arrive asynchronously.
  function deliver(p,a,id,b,socket) {
    needOwner(a)
    check(keys(b,['project','task','seat','packet']))
    const w=addressed(p,id,b.task,b.seat,b.packet), old=wakeOf(p,w)
    if(old) {
      check(old.spec===w.spec,409,'delivery id conflict')
      check(old.status==='accepted',409,'delivery unconfirmed; reconcile at destination')
      return {status:'accepted',bytes:old.bytes,repeated:true} // historical acknowledgment; no new token or send
    }
    if(w.job) liveJob(p,w)
    check(typeof adapters.deliver==='function',501,'terminal delivery not connected')
    const packet=render(p,w)
    if(w.job) {
      const dir=join(p.dir,'packets'); mkdirSync(dir,{recursive:true,mode:0o700})
      check(lstatSync(dir).isDirectory(),500)
      const path=join(dir,id+'.md'), tmp=path+'.'+secret()
      writeFileSync(tmp,packet,{flag:'wx',mode:0o600}); renameSync(tmp,path)
    }
    const env=issue(p,w,'sending',socket)
    const accepted=n=>{
      check(Number.isSafeInteger(n) && n===packet.length,502)
      mark(p,w,'accepted',n)
      return {status:'accepted',bytes:n,repeated:false}
    }
    const failed=e=>{
      if(e?.notSent===true) {
        sql('DELETE FROM wakes'+WHERE).run(p.id,w.task,w.k,w.ref,w.seat)
        check(false,503,'not sent; safe to retry')
      }
      mark(p,w,'unknown')
      check(false,502,'delivery unconfirmed; do not retry blindly')
    }
    try {
      const n=adapters.deliver({identity:{project:p.id,task:w.task,actor:a.actor},seat:w.seat,ref:id,
        bytes:Buffer.from(packet),env})
      if(n && typeof n.then==='function') return Promise.resolve(n).then(accepted).catch(failed)
      return accepted(n)
    } catch(e) { return failed(e) }
  }
  function originals(p,a,id,q) {
    // A discussion ticket opens its selected conversation only, never N4.
    if(a.k==='discussion') deny(a)
    const allowed=id===undefined ? ['scope','ref','q'] : ['scope','ref']
    const params=[...q.keys()]
    check(new Set(params).size===params.length && params.every(k=>allowed.includes(k)))
    const task=q.get('scope'), ref=q.get('ref')
    check(keyOK(task) && keyOK(ref) && (id===undefined || keyOK(id)),400,'scope and ref are required')
    scope(a,p.id,task)
    function visibleAnchor() {
      live(a)
      const v=scopedView(p,task,a)
      check(v.history.some(e=>e.command.id===ref && !e.redacted),404,'source anchor not found or not readable')
    }
    visibleAnchor()
    const identity={project:p.id,task,actor:a.actor,role:a.k==='owner'?'owner':'seat'}
    const where={identity,anchor:{task,ref}}
    if(a.k==='job') where.assignment={job:a.job,ref:a.ref}
    const get=id!==undefined, handler=get?adapters.sourceGet:adapters.sourceSearch
    check(typeof handler==='function',501,'source adapter not connected')
    const value=handler(get?{...where,id}:{...where,query:q.get('q')??'',limit:LIMIT})
    function finish(v) {
      visibleAnchor() // recheck ACL/lease after a possibly asynchronous source operation
      const within=x=>object(x) && keyOK(x.id) && x.ref===ref
      if(get) {
        check(v!==null,404,'original not found or not readable')
        check(within(v) && v.id===id,502,'source adapter returned a different original')
        return {original:v}
      }
      check(object(v) && Array.isArray(v.hits) && Number.isSafeInteger(v.total) && v.total>=0 &&
        v.hits.length===Math.min(v.total,LIMIT) && v.hits.every(within) &&
        new Set(v.hits.map(x=>x.id)).size===v.hits.length,502,'invalid source search result')
      return page(v.total,v.hits)
    }
    return value && typeof value.then==='function' ? Promise.resolve(value).then(finish) : finish(value)
  }
  function route(a,method,path,q,b,socket) {
    const p=projects.get(a.p), m=method+' '+path.join('/')
    if(m==='GET v1/projects') return {projects:[p.id]}
    if(path[0]!=='v1') check(false,404)
    if(path[1]==='projects' && path.length>=4) {
      scope(a,path[2]); const rest=path.slice(3), [head,id]=rest
      if(head==='tasks' && method==='GET') {
        if(rest.length===1) return {tasks:taskIds(p,a)}
        if(rest.length===2) {
          scope(a,p.id,id); check(p.tasks.has(id),404)
          return {task:summary(p,id,a)}
        }
      }
      if(head==='events') {
        if(method==='POST' && rest.length===1) return append(p,a,b)
        if(method==='GET' && rest.length===2) {
          const e=rows(p,a).find(e=>e.command.id===id); check(e,404,'not found')
          return {event:e}
        }
      }
      if(head==='search' && method==='GET' && rest.length===1) {
        const scopeId=q.get('scope'), tasks=scopeId?[scopeId]:taskIds(p,a)
        let total=0
        const hits=tasks.flatMap(t=>{
          const v=scopedView(p,t,a), seq=new Map(v.history.map(e=>[e.command.id,e.seq]))
          const found=search(v,a.actor,q.get('q')??'',LIMIT)
          total+=found.total // exact visible count, before room.search clips its messages
          return found.messages.map(x=>({...x,task:t,seq:seq.get(x.id)}))
        }).sort((x,y)=>y.seq-x.seq)
        return page(total,hits.slice(0,LIMIT))
      }
      if(head==='originals' && method==='GET' && rest.length<=2) return originals(p,a,id,q)
      if(head==='queues' && m.startsWith('GET ') && rest.length===1) {
        needOwner(a); const decision=[],anomalies=[],retrospective=[]
        for(const t of p.tasks) {
          const v=view(p,t,p.owner), closed=new Set(v.n2.flags.filter(f=>f.status==='done').map(f=>f.ref))
          decision.push(...brief(v,p.owner).questions.filter(x=>!closed.has(x.id)).map(x=>({task:t,...x})))
          retrospective.push(...v.n2.flags.filter(f=>f.status==='open').map(f=>({task:t,...f})))
          anomalies.push(...p.api.anomalies(p.dir,t,p.owner))
        }
        anomalies.push(...sql("SELECT task,actor,'SCOPE' AS code FROM denials WHERE p=?").all(p.id),
          ...sql("SELECT task,seat AS actor,'DELIVERY_UNKNOWN' AS code FROM wakes WHERE p=? AND status='unknown'").all(p.id))
        return {decision,anomalies,retrospective}
      }
      if(head==='packet' && method==='GET' && rest.length===1) {
        check(a.k!=='owner',400,'packet requires an issued seat credential')
        const d=a.k==='job' ? view(p,a.task,a.actor).history.find(e=>e.command.id===a.ref).command : null
        return {text:parts(p,a).text,context:{ref:a.ref,task:a.task,job:d?.job??null,line:d?.line??null,
          seat:a.actor,gen:d?.gen??null,rev:d?.rev??null,cand:d ?
            view(p,a.task,a.actor).lines.find(l=>l.job===d.job)?.candidate??null : null}}
      }
    }
    if(method==='POST' && path.length===4 && path[1]==='dispatches' && path[3]==='deliver') {
      needOwner(a); scope(a,b?.project); return deliver(p,a,path[2],b,socket)
    }
    const features=[
      ['POST',/^v1\/projects\/[^/]+\/pending$/,'pending'],
      ['POST',/^v1\/pending\/[^/]+\/sign$/,'sign'],
      ['GET',/^v1\/seats$/,'seats'],['GET',/^v1\/terminals\/[^/]+\/tail$/,'tail'],
      ['POST',/^v1\/devices\/pair$/,'pair'],['DELETE',/^v1\/devices\/[^/]+$/,'removeDevice'],
      ['POST',/^v1\/push\/subscribe$/,'subscribe'],['GET',/^v1\/usage$/,'usage']
    ]
    for(const [verb,re,name] of features) if(method===verb && re.test(path.join('/'))) {
      needOwner(a)
      const reserved=['actor','viewer','identity','binding','credential','token']
      check(!reserved.some(k=>q.has(k) || object(b) && Object.hasOwn(b,k)),400,'identity is not a request parameter')
      if(q.has('project')) scope(a,q.get('project'))
      if(object(b) && Object.hasOwn(b,'project')) scope(a,b.project)
      check(typeof adapters[name]==='function',501,'not connected: '+name)
      const value=adapters[name]({identity:{project:p.id,actor:a.actor,role:'owner'},path:[...path],
        query:Object.fromEntries(q),body:b})
      const finish=v=>{check(v!==undefined,502,'incomplete adapter response');return {result:v}}
      return value && typeof value.then==='function' ? Promise.resolve(value).then(finish) : finish(value)
    }
    check(false,404,'unknown route')
  }
  // In-process owner surface for the program that embeds this host. Never HTTP.
  function local(id) {
    const p=projects.get(id); check(p,404,'unknown project')
    const a={k:'owner',p:p.id,actor:p.owner}
    const job=(ref,task,seat,packet)=>{const w=addressed(p,ref,task,seat,packet);check(w.job,400);return w}
    return Object.freeze({owner:p.owner, dir:p.dir, tasks:()=>[...p.tasks],
      view:(task,viewer=p.owner)=>view(p,task,viewer),
      append:c=>append(p,a,c),
      get:(path,q={})=>route(a,'GET',['v1','projects',p.id,...path],new URLSearchParams(q),null,null),
      issue(ref,task,seat,packet,socket) {
        const w=job(ref,task,seat,packet), old=wakeOf(p,w)
        check(!old || old.status==='issued',409,'packet already sent','already_sent')
        liveJob(p,w); render(p,w)
        return issue(p,w,'issued',socket)
      },
      packet(ref,task,seat) {
        const w=wakeOf(p,{task,k:'job',ref,seat}); check(w,409,'no issued credential','not_open')
        liveJob(p,w); return render(p,w)
      },
      mark(ref,task,seat,status,bytes) {
        check(['accepted','unknown'].includes(status),500)
        mark(p,{task,k:'job',ref,seat},status,bytes)
      }})
  }
  return {auth,scope,route,local,rows:(a,p)=>{scope(a,p); return rows(projects.get(p),a)},ledgerProtocol:PROTOCOL}
}
