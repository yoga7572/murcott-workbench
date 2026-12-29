import { existsSync } from 'node:fs'
import { after as timer } from '../after.mjs'
import { hash,keyOK,keys } from '../host-store.mjs'
import { cliProblem,envProblem,parentProblem } from '../preflight.mjs'
import { refusal,refuse,REFUSALS } from '../refusals.mjs'
import { ordered } from '../ledger-auth.mjs'
import { assertCapacity,continueWriter,folderId,git,inspectCandidate,prepareReview,prepareWriter,removeReview,removeWriter,sameId,unsaved,writers } from '../dispatch/workspace.mjs'
import { KEEP_DAYS,LEGACY } from '../dispatch/recycle.mjs'
import { createChecks } from '../checks.mjs'
import { counterText,place,projectTask,settled } from './cards.mjs'
import { sessionKind } from './activity.mjs'
import { diff,isCommit,mergeBase,stats } from './diff.mjs'
import { docFiles,docText,PAGE_HEADERS,redact,searchCode,searchDocs,staticFile } from './files.mjs'

const LOCALES=['en','zh-Hans','zh-Hant','system']
const PROTOCOL=1, HITS=100, RETRY=5000, LINGER=120000, DELIVERY={queued:'queued',sending:'queued',sent:'sent',unknown:'unknown'}, NONE={phase:'none',seen:true,fault:null}
// What a person can type. An escape sequence could end the paste early.
const typeable=s=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(s)
const given=(v,ok)=>v===undefined || v===null || ok(v)
const words=(v,max=20000)=>typeof v==='string' && v.trim().length>0 && v.length<=max
const writeDigest=(route,body)=>hash(JSON.stringify([route,ordered(body)]))
export const taskLimits=(records,id)=>records.setting('task-limits:'+id) || null
// Old desktop receipts distinguish literal "at ..." text from an attached location.
const writtenAsText=(records,c)=>c.text.includes('\nat ') && records.write(c.id)?.digest===
  writeDigest('/ui/tasks/'+c.task+'/counter',{id:c.id,cand:c.cand,text:c.text})
export function counterLocation(records,c) {
  if(c.format==='plain' || writtenAsText(records,c)) return null
  const {path,line}=place(c.text)
  return path ? {ref:c.id,cand:c.cand,path,line} : null
}
const pad=n=>String(n).padStart(2,'0')
export function localTime(ms) {
  if(ms===null) return null
  // Milliseconds too: a card and the words of a seat often fall into one second.
  const d=new Date(ms), z=-d.getTimezoneOffset(), a=Math.abs(z)
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes())+
    ':'+pad(d.getSeconds())+'.'+String(d.getMilliseconds()).padStart(3,'0')+(z<0?'-':'+')+pad(Math.trunc(a/60))+':'+pad(a%60)
}
// Every refusal has a stable code for the client and an English line for logs.
// The owner's own surface. `ledger` is engine.local(project): this process is the
// owner's, so no owner credential exists to be stored, sent or stolen.
export async function probeSeat(seat,after,probe=envProblem) {
  try {return await probe(seat,{after})} catch(e) {
    return {code:'seat_env_unknown',detail:{seat:seat.name,why:redact(String(e?.message??e)).slice(0,300)}}
  }
}
// How a failure is told to whoever asked: a stable code, English words, and what fills the gaps in them.
export function told(e) {
  const signed=/confirmation device signature/.test(e.message)
  return {status:signed ? 409 : e.status ?? (e.code==='terminal_unreachable' ? 503 : e.code && Object.hasOwn(e,'notSent') ? 409 : 400),
    // An error nobody foresaw keeps its English words, so that the page can show them.
    code:signed ? 'signature_required' : REFUSALS.has(e.code) ? e.code : e.code==='ENOSPC' ? 'disk_full' : 'rejected',
    error:signed ? 'an enrolled device must sign this' : redact(String(e.message)).slice(0,500),
    ...(e.detail && !signed ? {detail:e.detail} : {})}
}
// Without `web` there is no page to serve; `api` is then the way in. `watching` says whether the
// terminals are worth a look every second; whoever says no asks for one with api.look().
export function createSurface({config,ledger,socket,fleet,backend,records,recycle,activity,sessions,web=null,clock=Date.now,after=timer,watching=()=>true,hasPreview=()=>false,taskLine=false}) {
  const {repo,meta}=config.project, seats=new Map(config.seats.map(s=>[s.id,s]))
  const cache=new Map(), pending=new Map(), busy=new Set(), streams=new Set(), later=new Map(), listeners=new Set()
  let rev=clock(), origin=null, reachable=false, timer=null, beat=0, closed=false

  const changed=()=>{if(closed) return;rev++;for(const res of streams) res.write('data: '+JSON.stringify({rev})+'\n\n');for(const f of listeners) f(rev)}
  const checks=createChecks({repo,ledger,fleet,released:recycle.released,releasedByOlder:recycle.releasedByOlder,...config.checks,changed,after,
    journal:taskLine ? records : null})
  function once(key,make) {
    if(!cache.has(key)) {if(cache.size>=64) cache.delete(cache.keys().next().value);cache.set(key,make())}
    return cache.get(key)
  }
  // --- what must be true before work is handed over
  const blocked=new Map() // seat -> what its CLI keeps from the commands it runs; null when nothing
  const baseProblem=()=>{
    try {head();return null}
    catch {return refusal(409,'base_missing','project.base is no commit of the repository: '+config.project.base,{base:config.project.base,path:repo})}
  }
  // What each folder was made for, by the journal of its dispatch.
  function roles() {
    const all=new Map()
    for(const id of ledger.tasks()) for(const {command:c} of ledger.view(id).history) {
      const tree=c.kind==='dispatch' && fleet.route(c.id)?.tree;if(tree) all.set(tree.cwd,tree.role==='dev' && recycle.releasedCopy(tree) ? 'released' : tree.role)
    }
    return all
  }
  const places=()=>parentProblem(config.worktrees.parent) ? null : writers(config.worktrees.parent,roles()).length
  const room=own=>assertCapacity(config.worktrees.parent,config.worktrees.max,roles(),own)
  let baseless=null
  async function probe(seat) {
    const was=JSON.stringify(blocked.get(seat.id)), p=await probeSeat(seat,after)
    blocked.set(seat.id,p);if(JSON.stringify(p)!==was) changed()
    return p
  }
  // Everything that is missing, at once, for the page to show before anybody presses a button.
  function setup() {
    const {parent,max}=config.worktrees, out=[parentProblem(parent),baseless,...config.seats.map(s=>cliProblem(s) ?? blocked.get(s.id))]
    if(!reachable) out.push({code:'terminal_unreachable',detail:{path:config.terminal.socket}})
    const used=places();if(used>=max) out.push({code:'worktree_limit',detail:{used,max}})
    try {if(recycle.other(parent)) out.push({code:'recycle_elsewhere',detail:{path:parent,to:recycle.dir}})} catch {} // named above
    return out.filter(Boolean).map(({code,detail})=>({code,...detail}))
  }
  // The same before each dispatch, first the cheap ones.
  async function ready(seat,fresh=true) {
    const first=parentProblem(config.worktrees.parent) ?? cliProblem(seat) ?? (fresh ? baseless=baseProblem() : null)
    if(first) throw first
    try {await backend.list()} catch {throw refusal(503,'terminal_unreachable','the terminal backend does not answer',{path:config.terminal.socket})}
    const p=await probe(seat);if(p?.code==='seat_env_blocked') throw p // an unknown answer is shown and blocks nothing
  }
  const head=()=>git(repo,['rev-parse','--verify',config.project.base+'^{commit}']).toString().trim()

  // --- reads
  function task(id) {
    refuse(keyOK(id) && ledger.tasks().includes(id),404,'not_found','no such task')
    const view=ledger.view(id), refs=new Map(view.history.filter(e=>e.command.kind==='dispatch')
      .map(e=>[e.command.job,e.command.id]))
    const baseOf=c=>fleet.route(refs.get(c.job))?.origin ??
      (isCommit(repo,c.cand) ? once('base '+c.cand,()=>mergeBase(repo,head(),c.cand)) : null)
    const p=projectTask(view,{taskLine,to:records.said,at:id=>localTime(records.time(id)),
      checking:checks.state,atFinish:checks.atFinish,interrupted:checks.interrupted,
      plainCounter:c=>taskLine && writtenAsText(records,c),
      terminal(c) {
        const s=fleet.status(c.id)
        // After reopening, retain the last reason only while this dispatch still has no terminal.
        const fault=taskLine && s.phase==='none' && !s.fault ? records.startFailure(c.id) : s.fault
        return {...s,fault,auto:records.handover(c.id)}
      },releasable,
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
    const tasks=ledger.tasks().map(task), held=new Map(), queues=ledger.get(['queues'])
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
    const legacy=recycle.legacy()
    // Who holds which working copy. A later round of a line holds the one of the earlier.
    for(const t of tasks) for(const c of t.cards) {
      const tree=c.type==='dispatch' && fleet.route(c.id)?.tree
      if(tree?.role==='review' && !tree.identity && existsSync(tree.cwd)) legacy.push({task:t.id,ref:c.id,role:'review',path:tree.cwd,...LEGACY})
      if(tree?.role==='dev' && !recycle.releasedCopy(tree) && existsSync(tree.cwd)) held.set(tree.cwd,{task:t.id,ref:c.id,seat:c.seat,release:c.actions.includes('release')})
    }
    return {locale:records.setting('locale')??'en',project:{id:config.project.id,name:config.project.name,
      checks:{commands:config.project.checks,auto:config.checks.auto}},
      setup:setup(),worktrees:{used:places(),max:config.worktrees.max,held:[...held.values()]},
      recycle:{days:KEEP_DAYS,...(legacy.length ? {legacy} : {}),items:recycle.list().map(({id,task,ref,seat,role,gen,at,until,bytes,from,path,modules})=>
        ({id,task,ref,seat,role,gen,at:localTime(at),until:localTime(until),bytes,from,path,modules}))},
      terminal:{backend:config.terminal.backend,reachable},
      seats:config.seats.map(s=>({id:s.id,name:s.name,vendor:s.vendor,state:seat(s)})),
      tasks:tasks.map(t=>({id:t.id,title:t.title,stage:t.stage,needsMe:t.needsMe})),
      queues:{
        decide:each((t,c)=>c.type==='question' && c.open ? item('question',t.id,c.id,c.text) :
          c.type==='candidate' && c.receipt && !c.verdict && c.actions.length ? item('candidate',t.id,c.id) :
          // Each seat that waits has an entry of its own, whatever else its task waits for.
          c.type==='dispatch' && c.waiting ? item(c.waiting,t.id,c.id) : null),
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
  function previewFolder(id,cand) {
    const t=task(id), c=t.proposals.get(cand)
    refuse(c,404,'not_found','no such candidate in this task')
    refuse(t.live.has(c.job),409,'replaced','a newer dispatch replaced this candidate')
    const tree=fleet.route(t.jobs.get(c.job).dispatch.id)?.tree
    refuse(tree && !recycle.releasedCopy(tree) && existsSync(tree.cwd),409,'already_released','this working copy was released')
    let same=false
    try { same=sameId(folderId(tree.cwd),tree.identity) && inspectCandidate(tree,cand).sameCleanCommit } catch {}
    refuse(same,409,'tree_dirty','the working copy no longer matches the candidate',{candidateChanged:true})
    return tree.cwd
  }
  // The list alone, as the host of the window shows it. diff() names at most 300 files and stats() counts all.
  function candidateFiles(id,cand) {
    const d=candidateDiff(id,cand), total=stats(repo,d.base,cand).files
    return {base:d.base,cand,total,truncated:total>d.files.length,files:d.files.map(({path,status,adds,dels})=>({path,status,adds,dels}))}
  }
  // One task as it is sent to a page.
  function page(id) {
    const t=task(id)
    return {task:{id:t.id,title:t.title,acceptance:t.acceptance,
      devices:t.view.n2.devices.filter(d=>d.active).length},
      composer:{to:[...seats.keys()],modes:['main','aside'],at:mentions(t)},cards:t.cards}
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
    const state=s.phase==='none' || s.alive===null ? 'unknown' : !s.alive || !existsSync(route.tree.cwd) ? 'finished' :
      s.status==='blocked' ? 'waiting' : s.status===null ? 'unknown' : ['idle','done'].includes(s.status) ? 'idle' : 'working'
    const r=route && kind ? await activity.read({ref,kind,cwd:route.tree.cwd,opened:route.opened??0,until:()=>nextRound(id,ref,route),opening:fleet.opening(ref)},
      after,state==='finished') : null
    return {dispatch:ref,seat:d.seat,source:r?.found ? 'session' : 'none',state,cursor:r?.cursor??null,more:r?.more??false,
      items:(r?.items??[]).map(i=>({...i,at:localTime(i.at)}))}
  }

  // --- writes
  const append=(id,taskId,kind,rest)=>ledger.append({id,task:taskId,kind,...rest})
  const cutTitle=id=>'title-from:'+id
  function createTask(b) {
    refuse(given(b.limits,words),400,'bad_request','task limits must be text')
    refuse(words(b.text) && given(b.title,v=>words(v,200)) && given(b.acceptance,words),400,'bad_request',
      'text is required; title and acceptance must be text')
    const titleOf=s=>s.trim().split(/[\r\n]/)[0].slice(0,200).trim(), named=b.title!=null
    b={...b,title:b.title??titleOf(b.text),acceptance:b.acceptance??b.text}
    // A cut title looks the same whether the owner typed it or the host made it, so the host
    // notes its own, before the title: a failure in between leaves no title without its note.
    // The first title of a task stays, and so does its note; until then a retry decides anew.
    if(!records.task(b.id)) {
      if(taskLine && (b.limits || taskLimits(records,b.id))) records.putSetting('task-limits:'+b.id,b.limits ?? '')
      const cut=!named && titleOf(b.acceptance)===b.title
      if(cut || records.setting(cutTitle(b.id))) records.putSetting(cutTitle(b.id),cut ? 'acceptance' : '')
    }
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
    const s=fleet.status(c.id);return s.phase!=='none' && s.alive!==false && existsSync(fleet.route(c.id).tree.cwd)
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
  // A program was started for this dispatch, or is being started, and is not known to be gone.
  // An uncertain hand-over into a terminal that sits idle holds nobody up.
  const atWork=ref=>{
    const s=fleet.status(ref)
    return busy.has(ref) || s.phase!=='none' && s.alive!==false && !(s.phase==='unsure' && s.idle===true)
  }
  // The round that a new development dispatch would push aside: at work, or delivered and not judged.
  function holder(t) {
    const j=[...t.jobs.values()].findLast(j=>j.dispatch.role==='dev' && t.live.has(j.dispatch.job))
    const is=why=>({why,ref:j.dispatch.id,seat:j.dispatch.seat,gen:j.dispatch.gen,cand:j.candidate?.cand??null})
    if(!j || settled(j)) return null
    return j.receipt ? is('undecided') : atWork(j.dispatch.id) ? is('in_progress') : null
  }
  function vacant(t) {
    const h=holder(t);if(!h) return
    const detail={seat:seats.get(h.seat)?.name??h.seat,n:h.gen}
    refuse(h.why!=='in_progress',409,'in_progress',h.seat+' is still at work on round '+h.gen,detail)
    refuse(false,409,'undecided','round '+h.gen+' waits for a verdict',detail)
  }
  // What naming a seat in this task would do now. The page shows it and asks for exactly that.
  function mentions(t) {
    const h=holder(t), next=Math.max(0,...rounds(t,'dev').map(c=>c.gen))+1
    return config.seats.map(s=>{
      const can=(does,more={})=>({seat:s.id,does,gen:h?.gen??next,target:null,by:h?.seat??null,why:null,...more})
      if(!h) return can('dev')
      const ear=listener(t,s.id)
      if(h.why==='in_progress') return s.id!==h.seat ? can(null,{why:'in_progress'}) : ear===h.ref ? can('say') : can(null,{why:'starting'})
      if(s.id===h.seat) return ear===h.ref ? can('say') : can(null,{why:'gone'})
      if(seats.get(h.seat)?.vendor===s.vendor || !seats.has(h.seat)) return can(null,{why:'same_vendor'})
      const review=[...t.jobs.values()].findLast(j=>j.dispatch.role==='review' && j.dispatch.seat===s.id && j.dispatch.target===h.cand && t.live.has(j.dispatch.job))
      if(review && !review.receipt && atWork(review.dispatch.id)) return ear===review.dispatch.id ? can('say',{target:h.cand}) : can(null,{why:'starting'})
      return can('review',{target:h.cand})
    })
  }
  function createDispatchEvent(id,b) {
    const t=task(id), seat=seats.get(b.seat), said=b.id+'.say', earlier=t.view.history.find(e=>e.command.id===said)?.command
    refuse(seat,400,'bad_request','unknown seat')
    refuse(given(b.text,words),400,'bad_request','text must be text')
    refuse(['dev','review'].includes(b.role),400,'bad_request','role must be dev or review')
    refuse(t.view.revision>0,409,'no_rule','the task has no acceptance rule yet')
    const same=t.view.history.find(e=>e.command.id===b.id)?.command
    if(same) {
      refuse(same.kind==='dispatch' && same.seat===b.seat && same.role===b.role,409,'id_conflict','this id is already used for something else')
      return {dispatch:b.id}
    }
    refuse(!earlier || earlier.text===b.text,409,'id_conflict','this id is already used for something else')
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
    if(b.role==='dev') {vacant(t);if(!heldBy(t,line)) room()}
    const gen=(t.view.lines.find(l=>l.line===line)?.generation??0)+1
    // The words and the work they start are one write: nothing between them waits, and a
    // repeated request with the same id adds only what is missing.
    if(b.text) {records.putSaid(said,b.seat);append(said,id,'say',{scope:'main',text:b.text})}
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
  const rounds=(t,line,before=Infinity)=>t.view.history.map(e=>e.command).filter(c=>c.kind==='dispatch' && c.role==='dev' &&
    c.line===line && c.gen<before)
  // The working copy an earlier round of this line left, if it is still there.
  function heldBy(t,line,before) {
    for(const c of rounds(t,line,before).reverse()) {const r=fleet.route(c.id);if(r && !recycle.releasedCopy(r.tree) && existsSync(r.tree.cwd)) return {ref:c.id,...r}}
    return null
  }
  function nextRound(id,ref,route) {
    const later=ledger.view(id).history.map(e=>e.command).filter(c=>c.kind==='dispatch' && c.id!==ref).map(c=>fleet.route(c.id))
      .filter(r=>r && r.tree.cwd===route.tree.cwd && r.opened>=route.opened && r.gen>route.gen)
    return later.length ? Math.min(...later.map(r=>r.opened)) : null
  }
  // Two programs must not write in one working copy, and none may lose the ground it
  // works on. Asks the terminal now, because the last look may be a second old.
  async function quiet(tree,task) {
    for(const c of ledger.view(task).history.map(e=>e.command)) {
      if(c.kind!=='dispatch' || fleet.route(c.id)?.tree.cwd!==tree.cwd || fleet.status(c.id).phase==='none') continue
      await fleet.poll(c.id)
      const s=fleet.status(c.id);if(s.alive===false) continue
      refuse(s.alive===true,503,'terminal_unreachable','the terminal backend does not say whether '+c.id+' still works',{path:config.terminal.socket})
      refuse(s.idle===true,409,'tree_in_use','the program of '+c.id+' is not idle in this working copy',{seat:seats.get(c.seat)?.name??c.seat})
    }
    refuse(!hasPreview(tree.cwd),409,'tree_in_use','close the candidate terminal before reusing or releasing this working copy',{preview:true})
  }
  const idleNow=ref=>{const s=fleet.status(ref);return s.phase==='none' || s.alive===false || s.alive===true && s.idle===true}
  const tidy=new Map() // looked at every few seconds, and always again before a release
  function look(ref) {
    const tree=fleet.route(ref)?.tree;let clean=false
    if(tree && existsSync(tree.cwd)) try {clean=!unsaved(tree)} catch {}
    tidy.set(ref,{clean});return clean
  }
  function releasable(c,over) {
    const tree=c.role==='dev' && over && fleet.route(c.id)?.tree
    if(!tree || recycle.releasedCopy(tree) || !existsSync(tree.cwd) || !idleNow(c.id)) return false
    const known=tidy.get(c.id);return known ? known.clean : look(c.id)
  }
  // What the recycle area remembers about a folder: the dispatch it was made for.
  const sourceOf=c=>({task:c.task,ref:c.id,seat:c.seat,line:c.line,gen:c.gen})
  // `ignored`: how many ignored files the owner was told of and agreed to let go.
  const release=(ref,{ignored=0})=>exclusive(ref,async()=>{
    refuse(Number.isSafeInteger(ignored) && ignored>=0,400,'bad_request','ignored must be a number of files')
    const decided=()=>{
      const {t,c}=dispatched(ref), job=t.jobs.get(c.job), tree=fleet.route(ref)?.tree
      refuse(c.role==='dev' && tree,409,'not_releasable','only the working copy of a development dispatch can be released')
      refuse(!recycle.releasedCopy(tree) && existsSync(tree.cwd),409,'already_released','this working copy was released before')
      refuse(t.live.has(c.job),409,'replaced','a newer dispatch works in this copy')
      refuse(settled(job),409,'no_verdict','the work in this copy has no verdict yet')
      return {tree,task:t.id,c}
    }
    const {tree,task,c}=decided();await quiet(tree,task);decided()
    try {removeWriter(tree,ignored,recycle,sourceOf({...c,task}))} catch(e) {if(REFUSALS.has(e.code)) {look(ref);throw e};throw refusal(409,'release_failed','the working copy was not moved to the recycle area: '+gitSaid(e),{why:gitSaid(e),path:tree.cwd})}
    tidy.delete(ref);return {dispatch:ref}
  })
  // A review is over when its receipt is in, or another took its place. Its program may
  // still be writing its last words, so the copy stays until it is idle, but not for ever.
  const stays=new Map() // a review copy that could not be moved -> when to try again
  function clearReviews() {
    let gone=false
    for(const id of ledger.tasks()) {
      const view=ledger.view(id), events=view.history.map(e=>e.command), live=new Set(view.lines.filter(l=>!l.voided).map(l=>l.job))
      for(const c of events) {
        const tree=c.kind==='dispatch' && c.role==='review' && fleet.route(c.id)?.tree
        if(!tree?.identity || busy.has(c.id) || stays.get(c.id)>clock() || !existsSync(tree.cwd)) continue
        const end=events.find(e=>e.kind==='receipt' && e.job===c.job) ?? (live.has(c.job) ? null : events.findLast(e=>e.kind==='dispatch' && e.line===c.line))
        if(!end || !idleNow(c.id) && clock()-(records.time(end.id)??0)<LINGER) continue
        try {removeReview(tree,recycle,sourceOf({...c,task:id}));gone=true} catch {stays.set(c.id,clock()+LINGER)} // it takes no place
      }
    }
    return gone
  }
  // Deletes for good, so only what the owner had on the screen.
  async function empty(b) {
    refuse(Array.isArray(b.items) && b.items.length && b.items.every(i=>typeof i==='string'),400,'bad_request','items must list what was on the screen')
    const left=await recycle.empty(b.items)
    refuse(!left.length,409,'recycle_failed',left.length+' item(s) could not be deleted',{n:left.length,why:redact(left[0]?.why ?? '').slice(0,300)})
    return {emptied:b.items.length}
  }
  const gitSaid=e=>redact(String(e.stderr||e.message).trim()).slice(0,300)
  // The first round's checkout is planned from the dispatch id alone, so a retry finds it
  // again. A later round of the line takes that checkout over.
  function checkout(t,c) {
    const known=fleet.route(c.id);if(known) return known
    const {parent}=config.worktrees
    const slug=(t.id.replace(/[^A-Za-z0-9_-]/g,'-').slice(0,24).replace(/^-+/,'')||'task')+'-'+hash(c.id).slice(0,8)
    const held=c.role==='dev' ? heldBy(t,c.line,c.gen) : null
    if(c.role==='dev' && !held) room(slug)
    const earlier=[...t.proposals.values()].findLast(p=>p.job.startsWith('dev.'))
    const start=c.role==='review' ? c.target : earlier?.cand ?? head()
    const origin=c.role==='review' ? null : earlier ? t.baseOf(earlier) ?? start : start
    const plan={repo,parent,leaf:slug,base:start,resume:true}
    let tree
    try {
      tree=c.role==='review' ? prepareReview(plan) : held ? continueWriter(held.tree,isCommit(repo,start) ? start : held.tree.base) :
        prepareWriter({...plan,branch:'murcott/'+slug,meta})
    } catch(e) {throw refusal(500,'checkout_failed','the checkout was not completed: '+gitSaid(e),{why:gitSaid(e)})}
    const r={project:config.project.id,task:t.id,ref:c.id,seat:c.seat,line:c.line,job:c.job,rev:c.rev,gen:c.gen,tree,origin,opened:clock(),...(held ? {after:held.ref} : {})}
    fleet.register(c.id,r)
    return r
  }
  function packetSpec(t,c,tree) {
    // The words this dispatch was started with; without any, the request that opened the task.
    const own=t.view.history.filter(e=>e.command.kind==='say' && e.actor===ledger.owner).map(e=>e.command)
    const asked=own.find(m=>m.id===c.id+'.say') ?? own[0]
    const acceptance=t.acceptance ?? '(not recorded; follow the current ruling)'
    // A title the host cut from the acceptance stands for all of it; the packet says it once.
    return {message:asked.id,requirements:[records.setting(cutTitle(t.id)) ? acceptance : t.title],
      ...(taskLine ? {limits:[c.role==='review' ? 'Read only. Do not change any files.' :
        'Work in the assigned working copy. Do not push.',taskLimits(records,t.id)].filter(Boolean).join('\n')} : {}),
      acceptance:[acceptance],worktree:tree.cwd,base:tree.base,
      checks:c.checks??config.project.checks,opinion:''}
  }
  async function exclusive(ref,work) {
    refuse(!busy.has(ref),409,'busy','this dispatch is being handled')
    busy.add(ref)
    try {return await work()} finally {busy.delete(ref);changed()}
  }
  const open=(ref,checked=false)=>exclusive(ref,async()=>{
    const before=active(ref), held=before.c.role==='dev' && !fleet.route(ref) && heldBy(before.t,before.c.line,before.c.gen)
    try {
      if(!checked) await ready(before.seat,!held && !fleet.route(ref) && before.c.role==='dev')
      if(held) await quiet(held.tree,before.t.id)
      const {t,c,seat}=active(ref)
      const {tree}=checkout(t,c)
      await fleet.open(ref,{argv:seat.command,path:seat.path,name:c.seat,
        issue:()=>ledger.issue(ref,t.id,c.seat,packetSpec(t,c,tree),socket)})
      return {dispatch:ref}
    } catch(e) {
      if(taskLine && fleet.status(ref).phase==='none') {
        const fault=REFUSALS.has(e.code) ? e.code : 'open_failed'
        fleet.blame(ref,fault)
        records.putStartFailure(ref,fault)
      }
      throw e
    }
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
    const t=task(id), seat=seats.get(b.seat), known=t.view.history.some(e=>e.command.id===b.id)
    if(seat && !known) {
      if(b.role==='dev') vacant(t)
      const held=b.role==='dev' && heldBy(t,'dev')
      if(b.start) await ready(seat,b.role==='dev' && !held)
      else {const p=parentProblem(config.worktrees.parent) ?? cliProblem(seat);if(p) throw p}
      if(held && b.start) await quiet(held.tree,id)
    }
    const r=createDispatchEvent(id,b);if(!b.start) return r
    const ref=r.dispatch;if(fleet.status(ref).phase!=='none') return r
    records.putHandover(ref)
    // The dispatch exists now, so a failure belongs on its card, where it can be opened again.
    try {await open(ref,true)} catch(e) {if(!fleet.status(ref).fault) fleet.blame(ref,REFUSALS.has(e.code) ? e.code : 'open_failed')}
    return r
  }
  async function start(b) {
    refuse(seats.has(b.seat),400,'bad_request','unknown seat')
    if(!ledger.tasks().includes(b.id)) {await ready(seats.get(b.seat));room()}
    const {seat,...rest}=b, {task:id}=createTask(rest);records.putSaid(id,seat)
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
  function openCandidate(t,b) {
    const c=t.proposals.get(b.cand)
    refuse(c,404,'not_found','no such candidate in this task')
    if(taskLine) {
      refuse(t.live.has(c.job),409,'replaced','a newer dispatch replaced this candidate')
      refuse(t.jobs.get(c.job).judge?.verdict!=='PASS',409,'stale','return this candidate before adding a counterexample',{accepted:true})
    }
    return c
  }
  function counter(id,b) {
    const c=openCandidate(task(id),b)
    refuse(words(b.text),400,'bad_request','text is required')
    refuse((b.path??null)===null || words(b.path,512) && !/[\r\n]/.test(b.path),400,'bad_request','invalid path')
    refuse((b.line??null)===null || b.path && Number.isSafeInteger(b.line) && b.line>0,400,'bad_request','invalid line')
    append(b.id,id,'counter',{cand:b.cand,ref:c.id,text:counterText(b.text,b.path,b.line),...(taskLine && !b.path ? {format:'plain'} : {})})
    return {task:id}
  }
  function resolveCounter(id,b) {
    const t=task(id), c=openCandidate(t,b), j=t.jobs.get(c.job)
    refuse(words(b.text) && words(b.ref),400,'bad_request','a counterexample and its resolution evidence are required')
    refuse(j.receipt,409,'no_receipt','the candidate has no receipt yet')
    refuse(b.judged===(j.judge?.id??null) && t.openCounters(c.cand).includes(b.ref),409,'stale','the verdict or counterexample has changed')
    append(b.id,id,'flag',{status:'done',ref:b.ref,cand:c.cand,text:b.text})
    return {task:id}
  }
  function check(id,b,digest) {
    const t=task(id), c=t.proposals.get(b.cand), j=c && t.jobs.get(c.job)
    refuse(c,404,'not_found','no such candidate in this task')
    refuse(t.live.has(c.job),409,'replaced','a newer dispatch replaced this candidate')
    refuse(j.receipt,409,'no_receipt','the candidate has no receipt yet')
    refuse(j.dispatch.checks,409,'no_checks','the dispatch names no commands')
    refuse(checks.add(c,j.dispatch,'owner',b.id,digest),409,'busy','the checks of this candidate are already running')
    return {task:id}
  }
  // No await between reading the open counterexamples and appending the verdict.
  function judge(id,b,requireCheck=false) {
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
    if(requireCheck && b.verdict==='PASS') {
      refuse(!t.openCounters(c.cand).length,409,'stale','return this round to resolve its counterexamples')
      const h=job.check
      refuse(!checks.interrupted(c.id,h?.id),409,'stale','the latest check was interrupted',{interrupted:true})
      // A check is evidence for one delivery only. Do not accept an earlier result during a rerun.
      refuse(!checks.state(c.id) && h?.ref===c.id && h.cand===c.cand && h.id===b.check &&
        h.results?.length && h.results.length===job.dispatch.checks?.length &&
        h.results.every((r,i)=>r.command===job.dispatch.checks[i]),
        409,'stale','review the latest completed check of this candidate first')
    }
    refuse(b.verdict==='PASS' || words(b.text),400,'bad_request','a FAIL needs a reason')
    append(b.id,id,'judge',{rev:c.rev,gen:c.gen,job:c.job,seat:c.seat,cand:b.cand,receipt:job.receipt.id,
      ref:job.judge?.id ?? job.receipt.id,verdict:b.verdict,text:words(b.text) ? b.text : b.verdict,
      ...(requireCheck && b.verdict==='PASS' ? {check:job.check.id} : {})})
    return {task:id,unsigned:t.view.n2.devices.length===0}
  }
  async function write(route,b,allowed,work) {
    refuse(keys(b,['id',...allowed]),400,'bad_request','unexpected or missing fields')
    refuse(keyOK(b.id) && b.id.length<=100,400,'bad_request','id is required: letters, digits and _.:- up to 100')
    const digest=writeDigest(route,b), old=pending.get(b.id) ?? records.write(b.id)
    const run=taskLine && records.requestedRun(b.id)
    if(run) {
      refuse(run.digest===digest,409,'id_conflict','this id was already used with other content')
      // A cached acknowledgement only means queued. A restart can lose the run, or the acknowledgement.
      const running=checks.state(run.candidate)?.event===run.event
      refuse(running || ledger.view(run.task).history.some(({command:c})=>
        c.kind==='check' && c.id===run.event && c.ref===run.candidate),
        409,'stale','this check was interrupted',{interrupted:true})
      return {task:run.task}
    }
    if(old) {
      refuse(old.digest===digest,409,'id_conflict','this id was already used with other content')
      return old.result
    }
    // Failures are not kept: the same id may be tried again after one.
    const result=(async()=>{const r=await work(b,digest);records.putWrite(b.id,digest,r);changed();return r})()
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
    if(m=match(get,/^\/ui\/tasks\/([^/]+)$/,path)) return reply(res,200,page(decodeURIComponent(m[1])))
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
      if(path==='/ui/recycle/empty') return run(['items'],empty)
      if(path==='/ui/start') return run(['text','seat','title','acceptance'],start)
      if(path==='/ui/tasks') return run(['title','text','acceptance'],createTask)
      if(m=/^\/ui\/tasks\/([^/]+)\/(say|dispatch|counter|judge|check)$/.exec(path)) {
        const id=decodeURIComponent(m[1]), [allowed,work]={
          say:[['text','to','mode'],say], dispatch:[['seat','role','target','start','text'],begin],
          counter:[['cand','text','path','line'],counter], judge:[['cand','verdict','text','seen','judged'],judge], check:[['cand'],check]}[m[2]]
        return run(allowed,b=>work(id,b))
      }
      if(m=/^\/ui\/dispatch\/([^/]+)\/(open|send|release)$/.exec(path)) {
        const ref=decodeURIComponent(m[1])
        return m[2]==='release' ? run(['ignored'],b=>release(ref,b)) : run([],()=>({open,send})[m[2]](ref))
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
      const f=web && staticFile(web,url.pathname)
      refuse(f,404,'not_found',url.pathname==='/' ? 'web/ has no page yet' : 'no such file')
      res.writeHead(200,{...PAGE_HEADERS,'Content-Type':f.type});res.end(req.method==='HEAD' ? undefined : f.body)
    } catch(e) {
      if(res.headersSent) {res.end();return true}
      const {status,...why}=told(e)
      reply(res,status,why)
    }
    return true
  }

  // --- terminal observation
  let looks=0, folder0=parentProblem(config.worktrees.parent)?.code
  async function watch() {
    let news=false
    try {await backend.list();news=!reachable;reachable=true} catch {news=reachable;reachable=false}
    // A terminal can be talked to after its receipt, so every known one is watched until it ends.
    for(const id of ledger.tasks()) for(const e of ledger.view(id).history) if(e.command.kind==='dispatch')
      try {news=await fleet.poll(e.command.id) || news} catch {}
    if(!closed) for(const id of ledger.tasks()) checks.scan(ledger.view(id))
    if(!closed) news=clearReviews() || news
    if(++looks%4===0) {
      if(!closed) try {recycle.sweep()} catch {}
      for(const [ref,{clean}] of tidy) news=look(ref)!==clean || news
      const now=baseProblem();news=now?.code!==baseless?.code || news;baseless=now
      const folder=parentProblem(config.worktrees.parent)?.code;news=folder!==folder0 || news;folder0=folder
    }
    if(streams.size) news=await activity.poll() || news
    if(closed) return
    if(news) changed()
    // Not awaited: the backend may hold a message while a person is typing there.
    for(const ref of records.handovers()) handOver(ref).catch(()=>{})
    for(const ref of records.waiting()) relay(ref).catch(()=>{})
  }
  // One look at a time, whoever asks for it.
  let looking=null
  const lookNow=()=>looking??=watch().finally(()=>{looking=null})
  // The same functions for a host that has no HTTP page: core/tasks/. `write` is the one way to change
  // anything, with the route as its HTTP path, so an id stands for one request however it came in.
  const api={
    read:{state,candidateDiff,candidateFiles,previewFolder,terminal,conversation,search,docs,
      task:id=>{const t=task(id), p=page(id);return {...p,task:{...p.task,stage:t.stage,needsMe:t.needsMe}}}},
    write,
    work:{start,createTask,say,begin,counter,resolveCounter,judge:(id,b)=>judge(id,b,true),check,open:ref=>open(ref),send,release,settings,empty},
    look:lookNow,
    subscribe(f) {listeners.add(f);return ()=>listeners.delete(f)}}
  return {handle,changed,api,
    async start(at) {
      origin=at;baseless=baseProblem()
      for(const s of config.seats) probe(s).catch(()=>{}) // not waited for: it may take seconds
      const loop=async()=>{
        if(!looks || watching()) await lookNow().catch(()=>{})
        if(++beat%20===0) for(const res of streams) res.write(': keep-alive\n\n')
        if(!closed) timer=setTimeout(loop,1000)
      }
      await loop()
    },
    close() {if(closed) return;closed=true;clearTimeout(timer);for(const res of streams) res.end()
      return Promise.all([checks.close(),recycle.close()]).finally(()=>records.close())}}
}
