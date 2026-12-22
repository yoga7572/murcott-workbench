import { hash,keyOK,keys } from '../host-store.mjs'
import { ordered } from '../ledger-auth.mjs'
import { assertCapacity,git,prepareReview,prepareWriter } from '../dispatch/workspace.mjs'
import { createChecks } from '../checks.mjs'
import { counterText,projectTask } from './cards.mjs'
import { sessionKind } from './activity.mjs'
import { diff,isCommit,mergeBase,stats } from './diff.mjs'
import { docFiles,docText,PAGE_HEADERS,redact,searchCode,searchDocs,staticFile } from './files.mjs'

const LOCALES=['en','zh-Hans','zh-Hant','system']
const PROTOCOL=1, HITS=100, RETRY=5000, DELIVERY={queued:'queued',sending:'queued',sent:'sent',unknown:'unknown'}, NONE={phase:'none',seen:true,fault:null}
export const refuse=(ok,status,code,message)=>{if(!ok) throw Object.assign(Error(message),{status,code})}
// What a person can type. An escape sequence could end the paste early.
const typeable=s=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(s)
const given=(v,ok)=>v===undefined || v===null || ok(v)
const words=(v,max=20000)=>typeof v==='string' && v.trim().length>0 && v.length<=max
const pad=n=>String(n).padStart(2,'0')
export function localTime(ms) {
  if(ms===null) return null
  const d=new Date(ms), z=-d.getTimezoneOffset(), a=Math.abs(z)
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes())+
    ':'+pad(d.getSeconds())+(z<0?'-':'+')+pad(Math.trunc(a/60))+':'+pad(a%60)
}
// Every refusal has a stable code for the client and an English line for logs.
// The owner's own surface. `ledger` is engine.local(project): this process is the
// owner's, so no owner credential exists to be stored, sent or stolen.
export function createSurface({config,ledger,socket,fleet,backend,records,activity,sessions,web,clock=Date.now}) {
  const {repo,meta}=config.project, seats=new Map(config.seats.map(s=>[s.id,s]))
  const cache=new Map(), pending=new Map(), busy=new Set(), streams=new Set(), later=new Map()
  let rev=clock(), origin=null, reachable=false, timer=null, beat=0, closed=false

  const changed=()=>{if(closed) return;rev++;for(const res of streams) res.write('data: '+JSON.stringify({rev})+'\n\n')}
  const checks=createChecks({repo,ledger,fleet,...config.checks,changed})
  function once(key,make) {
    if(!cache.has(key)) {if(cache.size>=64) cache.delete(cache.keys().next().value);cache.set(key,make())}
    return cache.get(key)
  }
  const head=()=>git(repo,['rev-parse','--verify',config.project.base+'^{commit}']).toString().trim()

  // --- reads
  function task(id) {
    refuse(keyOK(id) && ledger.tasks().includes(id),404,'not_found','no such task')
    const view=ledger.view(id), refs=new Map(view.history.filter(e=>e.command.kind==='dispatch')
      .map(e=>[e.command.job,e.command.id]))
    const baseOf=c=>fleet.route(refs.get(c.job))?.origin ??
      (isCommit(repo,c.cand) ? once('base '+c.cand,()=>mergeBase(repo,head(),c.cand)) : null)
    const p=projectTask(view,{to:records.said,at:id=>localTime(records.time(id)),
      checking:checks.state,
      terminal:c=>({...fleet.status(c.id),auto:records.handover(c.id)}),
      delivery:id=>DELIVERY[records.out(id)]??'none',
      stats(c) {
        const base=baseOf(c)
        if(!base || !isCommit(repo,c.cand)) return {base,files:null,adds:null,dels:null}
        return once('stats '+base+c.cand,()=>({base,...stats(repo,base,c.cand)}))
      }})
    const known=records.task(id), first=view.history.find(e=>e.command.kind==='say')?.command.text??id
    return {...p,id,view,baseOf,title:known?.title ?? first.split('\n')[0].slice(0,60),
      acceptance:known?.acceptance ?? null}
  }
  function state() {
    const tasks=ledger.tasks().map(task), queues=ledger.get(['queues'])
    const item=(kind,task,ref,text=null)=>({task,ref,kind,text})
    const each=f=>tasks.flatMap(t=>t.cards.flatMap(c=>f(t,c) ?? []))
    const STATE={received:'received',fault:'fault',unknown:'unknown'}
    const seat=s=>{
      const last=tasks.flatMap(t=>t.cards.filter(c=>c.type==='dispatch' && c.seat===s.id && c.stage!=='replaced')
        .map(c=>({stage:c.stage,seq:t.view.history.find(e=>e.command.id===c.id).seq,
          judged:t.cards.some(k=>k.type==='candidate' && k.verdict && t.proposals.get(k.cand)?.ref===c.id)})))
        .sort((a,b)=>b.seq-a.seq)[0]
      return !last || last.judged ? 'idle' : STATE[last.stage] ?? 'working'
    }
    return {locale:records.setting('locale')??'en',project:{id:config.project.id,name:config.project.name},
      terminal:{backend:config.terminal.backend,reachable},
      seats:config.seats.map(s=>({id:s.id,name:s.name,vendor:s.vendor,state:seat(s)})),
      tasks:tasks.map(t=>({id:t.id,title:t.title,stage:t.stage,needsMe:t.needsMe})),
      queues:{
        decide:each((t,c)=>c.type==='question' && c.open ? item('question',t.id,c.id,c.text) :
          c.type==='candidate' && c.receipt && !c.verdict && c.actions.length ? item('candidate',t.id,c.id) : null),
        // An unconfirmed delivery is already on its dispatch card, so only denials come from the host's own list.
        anomalies:[...each((t,c)=>c.type==='dispatch' && (c.stage==='fault' || c.fault==='send_unknown') ?
          item('delivery',t.id,c.id) : null),
          ...queues.anomalies.filter(a=>['SCOPE','ASSIGNMENT_SCOPE'].includes(a.code)).map(a=>item('denied',a.task,null))],
        review:queues.retrospective.map(f=>item('flag',f.task,f.ref,
          tasks.find(t=>t.id===f.task)?.view.history.find(e=>e.command.id===f.ref)?.command.text??null))}}
  }
  function candidateDiff(id,cand) {
    const t=task(id), c=t.proposals.get(cand)
    refuse(c,404,'not_found','no such candidate in this task')
    const base=t.baseOf(c)
    refuse(base && isCommit(repo,cand),409,'commit_missing','the candidate or its base commit is not in the repository')
    return once('diff '+base+cand,()=>diff(repo,base,cand))
  }
  function search(q) {
    const text=q.get('q')??''
    refuse((q.get('scope')??'project')==='project',400,'bad_request','scope must be project')
    refuse(text.length<=500 && !/[\0\n\r]/.test(text),400,'bad_request','q must be one line of at most 500 characters')
    const empty={q:text,total:0,shown:0,truncated:false,hits:[]}
    if(!text.trim()) return empty
    const talk=ledger.get(['search'],{q:text})
    const files=[...searchDocs(meta,text),...searchCode(repo,head(),text)]
    const hits=[...talk.hits.map(h=>({source:'message',task:h.task,ref:h.id,at:localTime(records.time(h.id)),
      text:redact(h.text??h.label??'').slice(0,300)})),...files].slice(0,HITS)
    const total=talk.total+files.length
    return {q:text,total,shown:hits.length,truncated:total>hits.length,hits}
  }
  function docs(path) {
    const files=docFiles(meta), pick=path??files[0]??null
    refuse(pick===null || files.includes(pick),404,'not_found','no such document')
    return {root:'meta',files,path:pick,text:pick===null ? '' : docText(meta,pick)}
  }
  async function terminal(id,ref) {
    const t=task(id), d=t.cards.find(c=>c.type==='dispatch' && c.id===ref)
    refuse(d,404,'not_found','no such dispatch in this task')
    const r=await fleet.read(ref) ?? {state:'unknown',text:'',complete:false}
    return {dispatch:ref,seat:d.seat,state:r.state,at:localTime(clock()),truncated:!r.complete,
      lines:redact(r.text).replace(/\s+$/,'').split('\n').filter((l,i,a)=>a.length>1 || l)}
  }

  async function conversation(id,ref,after) {
    const t=task(id), d=t.cards.find(c=>c.type==='dispatch' && c.id===ref)
    refuse(d,404,'not_found','no such dispatch in this task')
    const s=fleet.status(ref), route=fleet.route(ref), kind=sessionKind(seats.get(d.seat)?.vendor)
    const state=s.phase==='none' || s.alive===null ? 'unknown' : !s.alive ? 'finished' :
      s.status==='blocked' ? 'waiting' : s.status===null ? 'unknown' : ['idle','done'].includes(s.status) ? 'idle' : 'working'
    const r=route && kind ? await activity.read({ref,kind,cwd:route.tree.cwd,opened:route.opened??0,opening:fleet.opening(ref)},
      after,state==='finished') : null
    return {dispatch:ref,seat:d.seat,source:r?.found ? 'session' : 'none',state,cursor:r?.cursor??null,more:r?.more??false,
      items:(r?.items??[]).map(i=>({...i,at:localTime(i.at)}))}
  }

  // --- writes
  const append=(id,taskId,kind,rest)=>ledger.append({id,task:taskId,kind,...rest})
  function createTask(b) {
    refuse(words(b.text) && given(b.title,v=>words(v,200)) && given(b.acceptance,words),400,'bad_request',
      'text is required; title and acceptance must be text')
    b={...b,title:b.title??b.text.trim().split(/[\r\n]/)[0].slice(0,200),acceptance:b.acceptance??b.text}
    records.putTask(b.id,b.title.trim(),b.acceptance)
    append(b.id,b.id,'say',{scope:'main',text:b.text})
    append(b.id+'.rule',b.id,'rule',{prev:0,rev:1,void:[],ref:b.id,text:b.acceptance})
    return {task:b.id}
  }
  // The interface language stops here: it is read by state() and nothing else.
  function settings(b) {
    refuse(LOCALES.includes(b.locale),400,'bad_request','locale must be one of '+LOCALES.join(', '))
    records.putSetting('locale',b.locale)
    return {locale:b.locale}
  }
  // The newest terminal of this seat for this task that is not known to be gone.
  const listener=(t,seat)=>t.cards.findLast(c=>{
    if(c.type!=='dispatch' || c.seat!==seat || c.stage==='replaced') return false
    const s=fleet.status(c.id);return s.phase!=='none' && s.alive!==false
  })?.id
  function say(id,b) {
    const t=task(id)
    const to=b.to??null, mode=b.mode??'main'
    refuse(words(b.text),400,'bad_request','text is required')
    refuse(['main','aside'].includes(mode) && (to===null || seats.has(to)),400,'bad_request','unknown addressee or mode')
    refuse(to===null || mode==='aside' || typeable(b.text),400,'bad_request','text for a seat must not contain control characters')
    // A side question is kept in the record. It never reaches a terminal, whoever it names.
    const ref=mode==='main' && to && listener(t,to)
    if(to) records.putSaid(b.id,to)
    append(b.id,id,'say',{scope:mode,text:b.text})
    if(ref) {records.putOut(b.id,id,ref);relay(ref).catch(()=>{})}
    return {task:id}
  }
  function createDispatchEvent(id,b) {
    const t=task(id), seat=seats.get(b.seat)
    refuse(seat,400,'bad_request','unknown seat')
    refuse(['dev','review'].includes(b.role),400,'bad_request','role must be dev or review')
    refuse(t.view.revision>0,409,'no_rule','the task has no acceptance rule yet')
    const same=t.view.history.find(e=>e.command.id===b.id)?.command
    if(same) {
      refuse(same.kind==='dispatch' && same.seat===b.seat && same.role===b.role,409,'id_conflict','this id is already used for something else')
      return {dispatch:b.id}
    }
    let line='dev', target={}
    if(b.role==='review') {
      const c=t.proposals.get(b.target)
      refuse(c,400,'bad_request','a review needs a target candidate of this task')
      refuse(c.seat!==b.seat,409,'same_seat','the author cannot review its own candidate')
      const author=seats.get(c.seat)
      refuse(author && author.vendor!==seat.vendor,409,'same_vendor','the reviewer must come from another vendor')
      // One line per reviewer: replacing one never retires another's findings.
      line='review-'+hash(b.seat+' '+b.target).slice(0,12);target={target:b.target}
    } else refuse(b.target===undefined || b.target===null,400,'bad_request','a dev dispatch has no target')
    assertCapacity(config.worktrees.parent,config.worktrees.max)
    const gen=(t.view.lines.find(l=>l.line===line)?.generation??0)+1
    append(b.id,id,'dispatch',{rev:t.view.revision,line,gen,role:b.role,job:line+'.'+gen,seat:b.seat,
      checks:config.project.checks,...target})
    return {dispatch:b.id}
  }
  function dispatched(ref) {
    for(const id of ledger.tasks()) {
      const e=ledger.view(id).history.find(e=>e.command.id===ref && e.command.kind==='dispatch')
      if(e) return {t:task(id),c:e.command}
    }
    refuse(false,404,'not_found','no such dispatch')
  }
  function active(ref) {
    const {t,c}=dispatched(ref), job=t.jobs.get(c.job), seat=seats.get(c.seat)
    refuse(t.live.has(c.job),409,'replaced','this dispatch was replaced')
    refuse(!job.receipt,409,'already_received','this dispatch already has a receipt')
    refuse(seat,409,'seat_missing','the seat is no longer configured')
    return {t,c,seat}
  }
  // The checkout is planned from the dispatch id alone, so a retry finds it again.
  function checkout(t,c) {
    const known=fleet.route(c.id);if(known) return known
    const {parent,max}=config.worktrees
    const slug=(t.id.replace(/[^A-Za-z0-9_-]/g,'-').slice(0,24).replace(/^-+/,'')||'task')+'-'+hash(c.id).slice(0,8)
    assertCapacity(parent,max,slug)
    const earlier=[...t.proposals.values()].findLast(p=>p.job.startsWith('dev.'))
    const start=c.role==='review' ? c.target : earlier?.cand ?? head()
    const origin=c.role==='review' ? null : earlier ? t.baseOf(earlier) ?? start : start
    const plan={repo,parent,leaf:slug,base:start,resume:true}
    let tree
    try {tree=c.role==='review' ? prepareReview(plan) : prepareWriter({...plan,branch:'murcott/'+slug,meta})}
    catch(e) {refuse(false,500,'checkout_failed','the checkout was not completed: '+String(e.stderr||e.message).trim().slice(0,300))}
    const r={project:config.project.id,task:t.id,ref:c.id,seat:c.seat,line:c.line,job:c.job,rev:c.rev,gen:c.gen,tree,origin,opened:clock()}
    fleet.register(c.id,r)
    return r
  }
  function packetSpec(t,c,tree) {
    const asked=t.view.history.find(e=>e.command.kind==='say' && e.actor===ledger.owner).command
    return {message:asked.id,requirements:[t.title],
      acceptance:[t.acceptance ?? '(not recorded; follow the current ruling)'],worktree:tree.cwd,base:tree.base,
      checks:c.checks??config.project.checks,opinion:''}
  }
  async function exclusive(ref,work) {
    refuse(!busy.has(ref),409,'busy','this dispatch is being handled')
    busy.add(ref)
    try {return await work()} finally {busy.delete(ref);changed()}
  }
  const open=ref=>exclusive(ref,async()=>{
    const {t,c,seat}=active(ref)
    const {tree}=checkout(t,c)
    await fleet.open(ref,{argv:seat.command,path:seat.path,name:c.seat,
      issue:()=>ledger.issue(ref,t.id,c.seat,packetSpec(t,c,tree),socket)})
    return {dispatch:ref}
  })
  const send=ref=>exclusive(ref,async()=>{
    const {t,c}=active(ref)
    try {ledger.mark(ref,t.id,c.seat,'accepted',await fleet.send(ref,ledger.packet(ref,t.id,c.seat),()=>active(ref)))}
    catch(e) {if(e.code==='send_unknown') ledger.mark(ref,t.id,c.seat,'unknown');throw e}
    return {dispatch:ref}
  })
  // --- what the host does by itself
  // Creates nothing twice: every step is found again under the same id.
  async function begin(id,b) {
    refuse(given(b.start,v=>typeof v==='boolean'),400,'bad_request','start must be true or false')
    const r=createDispatchEvent(id,b);if(!b.start) return r
    const ref=r.dispatch;if(fleet.status(ref).phase!=='none') return r
    records.putHandover(ref)
    // The dispatch exists now, so a failure belongs on its card, where it can be opened again.
    try {await open(ref)} catch {if(!fleet.status(ref).fault) fleet.blame(ref,'open_failed')}
    return r
  }
  async function start(b) {
    refuse(seats.has(b.seat),400,'bad_request','unknown seat')
    if(!ledger.tasks().includes(b.id)) assertCapacity(config.worktrees.parent,config.worktrees.max)
    const {seat,...rest}=b, {task:id}=createTask(rest)
    return {task:id,...await begin(id,{id:b.id+'.dispatch',seat,role:'dev',start:true})}
  }
  const wait=ref=>busy.has(ref) || later.get(ref)>clock()
  // Hands the packet over the first time the CLI is idle. The journal of the
  // dispatch, not this call, is what makes a second one impossible.
  async function handOver(ref) {
    if(wait(ref)) return
    const s=fleet.status(ref)
    if(s.phase==='sent' || s.phase==='unsure') return records.endHandover(ref)
    try {active(ref)} catch {return records.endHandover(ref)}
    if(s.phase!=='opened' || !s.alive || !s.idle) return
    try {await send(ref)} catch {later.set(ref,clock()+RETRY)}
    if(!closed && ['sent','unsure'].includes(fleet.status(ref).phase)) {records.endHandover(ref);changed()}
  }
  // Types waiting words one at a time, each only into an idle CLI.
  async function relay(ref) {
    while(!closed && !wait(ref)) {
      const next=records.nextOut(ref), s=fleet.status(ref);if(!next) return
      const said=ledger.view(next.task).history.find(e=>e.command.id===next.id).command
      // Queued by a version that still typed side questions.
      if(said.scope==='aside') {records.setOut(next.id,'none');changed();continue}
      const current=()=>{const {t,c}=dispatched(ref);return t.live.has(c.job)}
      if(s.alive===false || !current()) {if(records.dropOut(ref)) changed();return}
      if(!s.alive || !s.idle || records.handover(ref) && s.phase==='opened') return
      // Line breaks as the CLI's own input has them; not one other character is changed.
      const text=said.text.replace(/\r\n?/g,'\n')
      let state='unknown', tried=false
      busy.add(ref)
      try {
        const ack=await fleet.say(ref,text,()=>{
          refuse(!closed && current(),409,'replaced','this dispatch was replaced')
          records.setOut(next.id,'sending');tried=true
        })
        // Typed, but no work began: it may still sit in the input line.
        if(ack.started!==false) state='sent'
      } catch(e) {if(!tried || e.notSent===true) state='queued'}
      finally {busy.delete(ref)}
      if(closed) return // a "sending" left behind is read as unknown by the next run
      records.setOut(next.id,state)
      if(state==='queued') {if(tried) later.set(ref,clock()+RETRY);return}
      changed()
    }
  }
  function counter(id,b) {
    const c=task(id).proposals.get(b.cand)
    refuse(c,404,'not_found','no such candidate in this task')
    refuse(words(b.text),400,'bad_request','text is required')
    refuse((b.path??null)===null || words(b.path,512) && !/\s/.test(b.path),400,'bad_request','invalid path')
    refuse((b.line??null)===null || b.path && Number.isSafeInteger(b.line) && b.line>0,400,'bad_request','invalid line')
    append(b.id,id,'counter',{cand:b.cand,ref:c.id,text:counterText(b.text,b.path,b.line)})
    return {task:id}
  }
  function check(id,b) {
    const t=task(id), c=t.proposals.get(b.cand), j=c && t.jobs.get(c.job)
    refuse(c,404,'not_found','no such candidate in this task')
    refuse(t.live.has(c.job),409,'replaced','a newer dispatch replaced this candidate')
    refuse(j.receipt,409,'no_receipt','the candidate has no receipt yet')
    refuse(j.dispatch.checks,409,'no_checks','the dispatch names no commands')
    refuse(checks.add(c,j.dispatch,'owner'),409,'busy','the checks of this candidate are already running')
    return {task:id}
  }
  // No await between reading the open counterexamples and appending the verdict.
  function judge(id,b) {
    const t=task(id), c=t.proposals.get(b.cand)
    refuse(c,404,'not_found','no such candidate in this task')
    refuse(['PASS','FAIL'].includes(b.verdict),400,'bad_request','verdict must be PASS or FAIL')
    refuse(Array.isArray(b.seen) && b.seen.every(s=>typeof s==='string'),400,'bad_request','seen must list the open counters on screen')
    refuse(b.judged===null || typeof b.judged==='string',400,'bad_request','judged must be the judgment on screen, or null')
    const missed=t.openCounters(b.cand).filter(x=>!b.seen.includes(x))
    refuse(!missed.length,409,'stale',missed.length+' open counter(s) were not on screen')
    const job=t.jobs.get(c.job)
    refuse(b.judged===(job.judge?.id??null),409,'stale','another judgment was not on screen')
    refuse(t.live.has(c.job),409,'replaced','a newer dispatch replaced this candidate')
    refuse(job.receipt,409,'no_receipt','the candidate has no receipt yet')
    refuse(b.verdict!=='PASS' || job.receipt.work==='DONE',409,'blocked_work','blocked work cannot pass')
    refuse(b.verdict==='PASS' || words(b.text),400,'bad_request','a FAIL needs a reason')
    append(b.id,id,'judge',{rev:c.rev,gen:c.gen,job:c.job,seat:c.seat,cand:b.cand,receipt:job.receipt.id,
      ref:job.judge?.id ?? job.receipt.id,verdict:b.verdict,text:words(b.text) ? b.text : b.verdict})
    return {task:id,unsigned:t.view.n2.devices.length===0}
  }
  async function write(route,b,allowed,work) {
    refuse(keys(b,['id',...allowed]),400,'bad_request','unexpected or missing fields')
    refuse(keyOK(b.id) && b.id.length<=100,400,'bad_request','id is required: letters, digits and _.:- up to 100')
    const digest=hash(JSON.stringify([route,ordered(b)])), old=pending.get(b.id) ?? records.write(b.id)
    if(old) {
      refuse(old.digest===digest,409,'id_conflict','this id was already used with other content')
      return old.result
    }
    // Failures are not kept: the same id may be tried again after one.
    const result=(async()=>{const r=await work(b);records.putWrite(b.id,digest,r);changed();return r})()
    pending.set(b.id,{digest,result})
    try {return await result} finally {pending.delete(b.id)}
  }

  // --- HTTP
  function reply(res,status,body,headers={}) {
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff',...headers})
    res.end(JSON.stringify(status<300 ? {protocol:PROTOCOL,...body} : body))
  }
  async function readBody(req) {
    const chunks=[];let n=0
    for await(const c of req) {n+=c.length;refuse(n<=1024*1024,413,'too_large','body too large');chunks.push(c)}
    try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}
    catch {refuse(false,400,'bad_request','invalid JSON')}
  }
  const match=(m,re,path)=>m && re.exec(path)
  async function answer(req,res,url) {
    const path=url.pathname, post=req.method==='POST', get=req.method==='GET', q=url.searchParams
    refuse(post || get,405,'method','GET or POST only')
    if(post) {
      refuse(req.headers.origin===origin,403,'bad_origin','wrong Origin')
      refuse(/^application\/json(?:;|$)/i.test(req.headers['content-type']??''),415,'bad_type','application/json required')
    }
    if(post && path==='/ui/login') {
      const cookie=sessions.login((await readBody(req))?.code)
      refuse(cookie,401,'bad_code','the code is wrong, expired or already used')
      return reply(res,200,{ok:true},{'Set-Cookie':cookie})
    }
    refuse(sessions.valid(req.headers.cookie),401,'signed_out','sign in first')
    let m
    if(get && path==='/ui/events') {
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-store','X-Accel-Buffering':'no'})
      streams.add(res);res.once('close',()=>streams.delete(res))
      res.write('data: '+JSON.stringify({rev})+'\n\n');return
    }
    if(get && path==='/ui/state') return reply(res,200,state())
    if(get && path==='/ui/search') return reply(res,200,search(q))
    if(get && path==='/ui/docs') return reply(res,200,docs(q.get('path')))
    if(m=match(get,/^\/ui\/tasks\/([^/]+)$/,path)) {
      const t=task(decodeURIComponent(m[1]))
      return reply(res,200,{task:{id:t.id,title:t.title,acceptance:t.acceptance},
        composer:{to:[...seats.keys()],modes:['main','aside']},cards:t.cards})
    }
    if(m=match(get,/^\/ui\/tasks\/([^/]+)\/diff$/,path))
      return reply(res,200,candidateDiff(decodeURIComponent(m[1]),q.get('cand')))
    if(m=match(get,/^\/ui\/tasks\/([^/]+)\/terminal$/,path))
      return reply(res,200,await terminal(decodeURIComponent(m[1]),q.get('dispatch')))
    if(m=match(get,/^\/ui\/tasks\/([^/]+)\/activity$/,path))
      return reply(res,200,await conversation(decodeURIComponent(m[1]),q.get('dispatch'),q.get('after')))
    if(post) {
      const b=await readBody(req), run=async(allowed,work)=>reply(res,200,await write(path,b,allowed,work))
      // Answered outside write(): a sign-in code is never stored.
      if(path==='/ui/pair') {
        refuse(keys(b,[]),400,'bad_request','unexpected fields')
        const {code,until}=sessions.invite()
        return reply(res,200,{url:origin+'/#code='+code,expires:localTime(until)})
      }
      if(path==='/ui/settings') return run(['locale'],settings)
      if(path==='/ui/start') return run(['text','seat','title','acceptance'],start)
      if(path==='/ui/tasks') return run(['title','text','acceptance'],createTask)
      if(m=/^\/ui\/tasks\/([^/]+)\/(say|dispatch|counter|judge|check)$/.exec(path)) {
        const id=decodeURIComponent(m[1]), [allowed,work]={
          say:[['text','to','mode'],say], dispatch:[['seat','role','target','start'],begin],
          counter:[['cand','text','path','line'],counter], judge:[['cand','verdict','text','seen','judged'],judge], check:[['cand'],check]}[m[2]]
        return run(allowed,b=>work(id,b))
      }
      if(m=/^\/ui\/dispatch\/([^/]+)\/(open|send)$/.exec(path)) {
        const ref=decodeURIComponent(m[1])
        return run([],()=>(m[2]==='open' ? open : send)(ref))
      }
    }
    refuse(false,404,'not_found','no such route')
  }
  async function handle(req,res) {
    const tcp=req.socket.remoteAddress!==undefined, url=new URL(req.url,'http://local.invalid')
    const ui=url.pathname.startsWith('/ui/')
    if(!ui && (!tcp || url.pathname.startsWith('/v1/'))) return false
    try {
      // A rebound DNS name resolves here but does not carry this host name.
      refuse(!tcp || 'http://'+req.headers.host===origin,421,'bad_host','use the address printed at start')
      if(ui) {await answer(req,res,url);return true}
      refuse(['GET','HEAD'].includes(req.method),405,'method','GET only')
      const f=staticFile(web,url.pathname)
      refuse(f,404,'not_found',url.pathname==='/' ? 'web/ has no page yet' : 'no such file')
      res.writeHead(200,{...PAGE_HEADERS,'Content-Type':f.type});res.end(req.method==='HEAD' ? undefined : f.body)
    } catch(e) {
      if(res.headersSent) {res.end();return true}
      const status=e.status ?? (e.code==='terminal_unreachable' ? 503 : e.code && Object.hasOwn(e,'notSent') ? 409 : 400)
      const signed=/confirmation device signature/.test(e.message)
      reply(res,signed ? 409 : status,{error:signed ? 'an enrolled device must sign this' : redact(String(e.message)).slice(0,500),
        code:signed ? 'signature_required' : typeof e.code==='string' ? e.code : 'rejected'})
    }
    return true
  }

  // --- terminal observation
  async function watch() {
    let news=false
    try {await backend.list();news=!reachable;reachable=true} catch {news=reachable;reachable=false}
    // A terminal can be talked to after its receipt, so every known one is watched until it ends.
    for(const id of ledger.tasks()) for(const e of ledger.view(id).history) if(e.command.kind==='dispatch')
      try {news=await fleet.poll(e.command.id) || news} catch {}
    if(!closed) for(const id of ledger.tasks()) checks.scan(ledger.view(id))
    if(streams.size) news=await activity.poll() || news
    if(closed) return
    if(news) changed()
    // Not awaited: the backend may hold a message while a person is typing there.
    for(const ref of records.handovers()) handOver(ref).catch(()=>{})
    for(const ref of records.waiting()) relay(ref).catch(()=>{})
  }
  return {handle,changed,
    async start(at) {
      origin=at
      const loop=async()=>{
        await watch().catch(()=>{})
        if(++beat%20===0) for(const res of streams) res.write(': keep-alive\n\n')
        if(!closed) timer=setTimeout(loop,1000)
      }
      await loop()
    },
    close() {if(closed) return;closed=true;clearTimeout(timer);for(const res of streams) res.end()
      return checks.close().finally(()=>records.close())}}
}
