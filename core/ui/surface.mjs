import { hash,keyOK,keys } from '../host-store.mjs'
import { ordered } from '../ledger-auth.mjs'
import { mask } from '../../sources/common.mjs'
import { assertCapacity,git,prepareReview,prepareWriter } from '../dispatch/workspace.mjs'
import { counterText,projectTask } from './cards.mjs'
import { diff,isCommit,mergeBase,stats } from './diff.mjs'
import { docFiles,docText,PAGE_HEADERS,searchCode,searchDocs,staticFile } from './files.mjs'

const PROTOCOL=1, HITS=100, NONE={phase:'none',seen:true,fault:null}
export const refuse=(ok,status,code,message)=>{if(!ok) throw Object.assign(Error(message),{status,code})}
const words=(v,max=20000)=>typeof v==='string' && v.trim().length>0 && v.length<=max
const pad=n=>String(n).padStart(2,'0')
export function localTime(ms) {
  if(ms===null) return null
  const d=new Date(ms), z=-d.getTimezoneOffset(), a=Math.abs(z)
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+pad(d.getHours())+':'+pad(d.getMinutes())+
    ':'+pad(d.getSeconds())+(z<0?'-':'+')+pad(Math.trunc(a/60))+':'+pad(a%60)
}
const ANOMALIES={SCOPE:'席位嘗試了授權以外的動作',ASSIGNMENT_SCOPE:'席位用過期或不符的派單交件',
  DELIVERY_UNKNOWN:'任務包送達結果不明'}

// The owner's own surface. `ledger` is engine.local(project): this process is the
// owner's, so no owner credential exists to be stored, sent or stolen.
export function createSurface({config,ledger,socket,fleet,backend,records,sessions,web,clock=Date.now}) {
  const {repo,meta}=config.project, seats=new Map(config.seats.map(s=>[s.id,s]))
  const cache=new Map(), pending=new Map(), busy=new Set(), streams=new Set()
  let rev=clock(), origin=null, reachable=false, timer=null, beat=0, closed=false

  const changed=()=>{rev++;for(const res of streams) res.write('data: '+JSON.stringify({rev})+'\n\n')}
  function once(key,make) {
    if(!cache.has(key)) {if(cache.size>=64) cache.delete(cache.keys().next().value);cache.set(key,make())}
    return cache.get(key)
  }
  const head=()=>git(repo,['rev-parse','--verify',config.project.base+'^{commit}']).toString().trim()

  // --- reads
  function task(id) {
    refuse(keyOK(id) && ledger.tasks().includes(id),404,'not_found','沒有這個任務')
    const view=ledger.view(id), refs=new Map(view.history.filter(e=>e.command.kind==='dispatch')
      .map(e=>[e.command.job,e.command.id]))
    const baseOf=c=>fleet.route(refs.get(c.job))?.origin ??
      (isCommit(repo,c.cand) ? once('base '+c.cand,()=>mergeBase(repo,head(),c.cand)) : null)
    const p=projectTask(view,{to:records.said,at:id=>localTime(records.time(id)),
      terminal:c=>fleet.status(c.id),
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
    const decide=tasks.flatMap(t=>t.cards.flatMap(c=>
      c.type==='question' && c.open ? [{task:t.id,ref:c.id,text:c.text}] :
      c.type==='candidate' && c.receipt && !c.verdict && c.actions.length ? [{task:t.id,ref:c.id,text:'候選待驗收'}] : []))
    const faults=tasks.flatMap(t=>t.cards.filter(c=>c.type==='dispatch' && c.stage==='執行異常')
      .map(c=>({task:t.id,ref:c.id,text:c.seat+'：'+(c.fault??c.stage)})))
    const seat=s=>{
      const last=tasks.flatMap(t=>t.cards.filter(c=>c.type==='dispatch' && c.seat===s.id && c.stage!=='已被取代')
        .map(c=>({stage:c.stage,seq:t.view.history.find(e=>e.command.id===c.id).seq,
          judged:t.cards.some(k=>k.type==='candidate' && k.verdict && t.proposals.get(k.cand)?.ref===c.id)})))
        .sort((a,b)=>b.seq-a.seq)[0]
      return !last || last.judged ? '可派工' : last.stage
    }
    return {project:{id:config.project.id,name:config.project.name},
      terminal:{backend:config.terminal.backend,reachable},
      seats:config.seats.map(s=>({id:s.id,name:s.name,vendor:s.vendor,state:seat(s)})),
      tasks:tasks.map(t=>({id:t.id,title:t.title,stage:t.stage,needsMe:t.needsMe})),
      queues:{decide,
        anomalies:[...faults,...queues.anomalies.map(a=>({task:a.task,ref:null,
          text:(a.actor??'席位')+'：'+(ANOMALIES[a.code]??a.code)}))],
        review:queues.retrospective.map(f=>({task:f.task,ref:f.ref,
          text:tasks.find(t=>t.id===f.task)?.view.history.find(e=>e.command.id===f.ref)?.command.text??''}))}}
  }
  function candidateDiff(id,cand) {
    const t=task(id), c=t.proposals.get(cand)
    refuse(c,404,'not_found','這個任務沒有這個候選')
    const base=t.baseOf(c)
    refuse(base && isCommit(repo,cand),409,'commit_missing','倉庫裡找不到這個候選或它的基準提交')
    return once('diff '+base+cand,()=>diff(repo,base,cand))
  }
  function search(q) {
    const text=q.get('q')??''
    refuse((q.get('scope')??'project')==='project',400,'bad_request','scope 只支援 project')
    refuse(text.length<=500 && !/[\0\n\r]/.test(text),400,'bad_request','搜尋詞只能是一行，500 字以內')
    const empty={q:text,total:0,shown:0,truncated:false,hits:[]}
    if(!text.trim()) return empty
    const talk=ledger.get(['search'],{q:text})
    const files=[...searchDocs(meta,text),...searchCode(repo,head(),text)]
    const hits=[...talk.hits.map(h=>({source:'討論',task:h.task,ref:h.id,at:localTime(records.time(h.id)),
      text:mask(h.text??h.label??'').slice(0,300)})),...files].slice(0,HITS)
    const total=talk.total+files.length
    return {q:text,total,shown:hits.length,truncated:total>hits.length,hits}
  }
  function docs(path) {
    const files=docFiles(meta), pick=path??files[0]??null
    refuse(pick===null || files.includes(pick),404,'not_found','沒有這份文件')
    return {root:'meta',files,path:pick,text:pick===null ? '' : docText(meta,pick)}
  }
  async function terminal(id,ref) {
    const t=task(id), d=t.cards.find(c=>c.type==='dispatch' && c.id===ref)
    refuse(d,404,'not_found','這個任務沒有這張派單')
    const r=await fleet.read(ref) ?? {state:'unknown',text:'',complete:false}
    return {dispatch:ref,seat:d.seat,state:r.state,at:localTime(clock()),truncated:!r.complete,
      lines:mask(r.text).replace(/\s+$/,'').split('\n').filter((l,i,a)=>a.length>1 || l)}
  }

  // --- writes
  const append=(id,taskId,kind,rest)=>ledger.append({id,task:taskId,kind,...rest})
  function createTask(b) {
    refuse(words(b.title,200) && words(b.text) && words(b.acceptance),400,'bad_request','標題、需求與完成條件都要填')
    records.putTask(b.id,b.title.trim(),b.acceptance)
    append(b.id,b.id,'say',{scope:'main',text:b.text})
    append(b.id+'.rule',b.id,'rule',{prev:0,rev:1,void:[],ref:b.id,text:b.acceptance})
    return {task:b.id}
  }
  function say(id,b) {
    task(id)
    const to=b.to??null, mode=b.mode??'main'
    refuse(words(b.text),400,'bad_request','訊息不能是空的')
    refuse(['main','aside'].includes(mode) && (to===null || seats.has(to)),400,'bad_request','不認得的對象或模式')
    if(to) records.putSaid(b.id,to)
    append(b.id,id,'say',{scope:mode,text:b.text})
    return {task:id}
  }
  function createDispatchEvent(id,b) {
    const t=task(id), seat=seats.get(b.seat)
    refuse(seat,400,'bad_request','不認得的席位')
    refuse(['dev','review'].includes(b.role),400,'bad_request','角色只有 dev 或 review')
    refuse(t.view.revision>0,409,'no_rule','這個任務還沒有完成條件')
    const same=t.view.history.find(e=>e.command.id===b.id)?.command
    if(same) {
      refuse(same.kind==='dispatch' && same.seat===b.seat && same.role===b.role,409,'id_conflict','這個 id 已用在別的事上')
      return {dispatch:b.id}
    }
    let line='dev', target={}
    if(b.role==='review') {
      const c=t.proposals.get(b.target)
      refuse(c,400,'bad_request','審查要指定這個任務的候選')
      refuse(c.seat!==b.seat,409,'same_seat','不能讓作者審自己的候選')
      const author=seats.get(c.seat)
      refuse(author && author.vendor!==seat.vendor,409,'same_vendor','審查席位不能和作者同一家供應商')
      // One line per reviewer: replacing one never retires another's findings.
      line='review-'+hash(b.seat+' '+b.target).slice(0,12);target={target:b.target}
    } else refuse(b.target===undefined || b.target===null,400,'bad_request','開發派單不帶 target')
    assertCapacity(config.worktrees.parent,config.worktrees.max)
    const gen=(t.view.lines.find(l=>l.line===line)?.generation??0)+1
    append(b.id,id,'dispatch',{rev:t.view.revision,line,gen,role:b.role,job:line+'.'+gen,seat:b.seat,...target})
    return {dispatch:b.id}
  }
  function dispatched(ref) {
    for(const id of ledger.tasks()) {
      const e=ledger.view(id).history.find(e=>e.command.id===ref && e.command.kind==='dispatch')
      if(e) return {t:task(id),c:e.command}
    }
    refuse(false,404,'not_found','沒有這張派單')
  }
  function active(ref) {
    const {t,c}=dispatched(ref), job=t.jobs.get(c.job), seat=seats.get(c.seat)
    refuse(t.live.has(c.job),409,'superseded','這張派單已被取代')
    refuse(!job.receipt,409,'already_done','這張派單已回執')
    refuse(seat,409,'seat_missing','設定檔裡已沒有這個席位')
    return {t,c,seat}
  }
  // The checkout is planned from the dispatch id alone, so a retry finds it again.
  function checkout(t,c) {
    const known=fleet.route(c.id);if(known) return known
    const tag=hash(c.id).slice(0,8), {parent,max}=config.worktrees
    const slug=(t.id.replace(/[^A-Za-z0-9_-]/g,'-').slice(0,24).replace(/^-+/,'')||'task')+'-'+tag
    const earlier=[...t.proposals.values()].findLast(p=>p.job.startsWith('dev.'))
    const start=c.role==='review' ? c.target : earlier?.cand ?? head()
    const origin=c.role==='review' ? null : earlier ? t.baseOf(earlier) ?? start : start
    let tree
    if(c.role==='dev') {
      const plan={repo,parent,leaf:slug,branch:'murcott/'+slug,base:start,meta,resume:true}
      try {tree=prepareWriter(plan)}
      catch(e) {
        if(e.code==='worktree_limit') throw e
        refuse(false,500,'checkout_failed','工作樹沒有建好，可以重試：'+String(e.stderr||e.message).trim().slice(0,300))
      }
    } else tree=prepareReview({repo,parent,leaf:slug,base:start})
    const r={project:config.project.id,task:t.id,ref:c.id,seat:c.seat,line:c.line,job:c.job,rev:c.rev,gen:c.gen,tree,origin}
    fleet.register(c.id,r)
    return r
  }
  function packetSpec(t,c,tree) {
    const visible=ledger.view(t.id,c.seat).history.filter(e=>!e.redacted && typeof e.command.text==='string')
    const asked=visible.find(e=>e.command.kind==='say' && e.actor===ledger.owner)
    const verdict=c.role==='dev' && visible.findLast(e=>e.command.kind==='judge' && e.command.verdict==='FAIL')
    return {message:(verdict||asked).command.id,requirements:[asked.command.text],
      acceptance:[t.acceptance ?? '（未記錄完成條件，依現行裁決）'],worktree:tree.cwd,base:tree.base,
      checks:config.project.checks,opinion:'（無）'}
  }
  async function exclusive(ref,work) {
    refuse(!busy.has(ref),409,'busy','這張派單正在處理')
    busy.add(ref)
    try {return await work()} finally {busy.delete(ref);changed()}
  }
  const open=ref=>exclusive(ref,async()=>{
    const {t,c,seat}=active(ref), known=fleet.route(ref)
    if(!known) assertCapacity(config.worktrees.parent,config.worktrees.max)
    const {tree}=checkout(t,c)
    await fleet.open(ref,{argv:seat.command,path:seat.path,name:c.seat,
      issue:()=>ledger.issue(ref,t.id,c.seat,packetSpec(t,c,tree),socket)})
    return {dispatch:ref}
  })
  const send=ref=>exclusive(ref,async()=>{
    const {t,c}=active(ref)
    try {ledger.mark(ref,t.id,c.seat,'accepted',await fleet.send(ref,ledger.packet(ref,t.id,c.seat)))}
    catch(e) {if(e.code==='send_unknown') ledger.mark(ref,t.id,c.seat,'unknown');throw e}
    return {dispatch:ref}
  })
  function counter(id,b) {
    const c=task(id).proposals.get(b.cand)
    refuse(c,404,'not_found','這個任務沒有這個候選')
    refuse(words(b.text),400,'bad_request','反例要寫內容')
    refuse((b.path??null)===null || words(b.path,512) && !/\s/.test(b.path),400,'bad_request','檔案路徑不對')
    refuse((b.line??null)===null || b.path && Number.isSafeInteger(b.line) && b.line>0,400,'bad_request','行號不對')
    append(b.id,id,'counter',{cand:b.cand,ref:c.id,text:counterText(b.text,b.path,b.line)})
    return {task:id}
  }
  // No await between reading the open counterexamples and appending the verdict.
  function judge(id,b) {
    const t=task(id), c=t.proposals.get(b.cand)
    refuse(c,404,'not_found','這個任務沒有這個候選')
    refuse(['PASS','FAIL'].includes(b.verdict),400,'bad_request','裁決只有 PASS 或 FAIL')
    refuse(Array.isArray(b.seen) && b.seen.every(s=>typeof s==='string'),400,'bad_request','要附上畫面上的反例')
    const missed=t.openCounters(b.cand).filter(x=>!b.seen.includes(x))
    refuse(!missed.length,409,'stale','剛才又來了 '+missed.length+' 個反例，請看過再決定')
    const job=t.jobs.get(c.job)
    refuse(t.live.has(c.job),409,'superseded','這個候選已被新的派單取代')
    refuse(job.receipt,409,'no_receipt','這個候選還沒有回執')
    refuse(b.verdict!=='PASS' || job.receipt.work==='DONE',409,'blocked_work','席位回報受阻，不能通過')
    refuse(b.verdict==='PASS' || words(b.text),400,'bad_request','退回要寫原因')
    append(b.id,id,'judge',{rev:c.rev,gen:c.gen,job:c.job,seat:c.seat,cand:b.cand,receipt:job.receipt.id,
      ref:job.judge?.id ?? job.receipt.id,verdict:b.verdict,text:words(b.text) ? b.text : '通過'})
    return {task:id,unsigned:t.view.n2.devices.length===0}
  }
  async function write(route,b,allowed,work) {
    refuse(keys(b,['id',...allowed]),400,'bad_request','欄位不對')
    refuse(keyOK(b.id) && b.id.length<=100,400,'bad_request','需要 id（英數與 _.:-，100 字以內）')
    const digest=hash(JSON.stringify([route,ordered(b)])), old=pending.get(b.id) ?? records.write(b.id)
    if(old) {
      refuse(old.digest===digest,409,'id_conflict','這個 id 已用在別的內容')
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
    for await(const c of req) {n+=c.length;refuse(n<=1024*1024,413,'too_large','內容太大');chunks.push(c)}
    try {return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)))}
    catch {refuse(false,400,'bad_request','不是有效的 JSON')}
  }
  const match=(m,re,path)=>m && re.exec(path)
  async function answer(req,res,url) {
    const path=url.pathname, post=req.method==='POST', get=req.method==='GET', q=url.searchParams
    refuse(post || get,405,'method','只支援 GET 與 POST')
    if(post) {
      refuse(req.headers.origin===origin,403,'bad_origin','請求來源不對')
      refuse(/^application\/json(?:;|$)/i.test(req.headers['content-type']??''),415,'bad_type','需要 application/json')
    }
    if(post && path==='/ui/login') {
      const cookie=sessions.login((await readBody(req))?.code)
      refuse(cookie,401,'bad_code','登入碼不對或已用過，請重開主機取得新的')
      return reply(res,200,{ok:true},{'Set-Cookie':cookie})
    }
    refuse(sessions.valid(req.headers.cookie),401,'signed_out','請先登入')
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
    if(post) {
      const b=await readBody(req), run=async(allowed,work)=>reply(res,200,await write(path,b,allowed,work))
      if(path==='/ui/tasks') return run(['title','text','acceptance'],createTask)
      if(m=/^\/ui\/tasks\/([^/]+)\/(say|dispatch|counter|judge)$/.exec(path)) {
        const id=decodeURIComponent(m[1]), [allowed,work]={
          say:[['text','to','mode'],say], dispatch:[['seat','role','target'],createDispatchEvent],
          counter:[['cand','text','path','line'],counter], judge:[['cand','verdict','text','seen'],judge]}[m[2]]
        return run(allowed,b=>work(id,b))
      }
      if(m=/^\/ui\/dispatch\/([^/]+)\/(open|send)$/.exec(path)) {
        const ref=decodeURIComponent(m[1])
        return run([],()=>(m[2]==='open' ? open : send)(ref))
      }
    }
    refuse(false,404,'not_found','沒有這個路徑')
  }
  async function handle(req,res) {
    const tcp=req.socket.remoteAddress!==undefined, url=new URL(req.url,'http://local.invalid')
    const ui=url.pathname.startsWith('/ui/')
    if(!ui && (!tcp || url.pathname.startsWith('/v1/'))) return false
    try {
      // A rebound DNS name resolves here but does not carry this host name.
      refuse(!tcp || 'http://'+req.headers.host===origin,421,'bad_host','請用啟動時印出的網址')
      if(ui) {await answer(req,res,url);return true}
      refuse(['GET','HEAD'].includes(req.method),405,'method','只支援 GET')
      const f=staticFile(web,url.pathname)
      refuse(f,404,'not_found',url.pathname==='/' ? 'web/ 還沒有畫面' : '沒有這個檔案')
      res.writeHead(200,{...PAGE_HEADERS,'Content-Type':f.type});res.end(req.method==='HEAD' ? undefined : f.body)
    } catch(e) {
      if(res.headersSent) {res.end();return true}
      const status=e.status ?? (e.code==='terminal_unreachable' ? 503 : e.code && Object.hasOwn(e,'notSent') ? 409 : 400)
      const signed=/confirmation device signature/.test(e.message)
      reply(res,signed ? 409 : status,{error:signed ? '這一步要用已登記的確認裝置簽署' : mask(String(e.message)).slice(0,500),
        code:signed ? 'signature_required' : typeof e.code==='string' ? e.code : 'rejected'})
    }
    return true
  }

  // --- terminal observation
  async function watch() {
    let news=false
    try {await backend.list();news=!reachable;reachable=true} catch {news=reachable;reachable=false}
    for(const id of ledger.tasks()) for(const l of ledger.view(id).lines) {
      if(l.voided || l.receipt) continue
      const ref=ledger.view(id).history.find(e=>e.command.kind==='dispatch' && e.command.job===l.job)?.command.id
      if(ref) try {news=await fleet.poll(ref) || news} catch {}
    }
    if(news && !closed) changed()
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
    close() {closed=true;clearTimeout(timer);for(const res of streams) res.end();records.close()}}
}
