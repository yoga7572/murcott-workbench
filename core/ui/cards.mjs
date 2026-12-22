// Pure projection: ledger view + recorded extras + terminal facts -> the frozen UI JSON.
// No I/O here. A fact nobody established stays null.
const N7=/\nN7 (\{.*\})\s*$/
const PLACE=/\nat (\S+?)(?::([1-9][0-9]*))?$/

export function counterText(text,path,line) {
  return path ? text+'\nat '+path+(line ? ':'+line : '') : text
}
function place(text) {
  const m=PLACE.exec(text)
  return m ? {text:text.slice(0,m.index),path:m[1],line:m[2]?Number(m[2]):null} : {text,path:null,line:null}
}
export function note(text) {
  const m=N7.exec(text)
  if(!m) return {note:text,dirty:null}
  let dirty=null
  try {const v=JSON.parse(m[1]).dirty;if(typeof v==='boolean') dirty=v} catch {}
  return {note:text.slice(0,m.index),dirty}
}

// ledger: {receipt,live}. terminal: what core/dispatch reports for this dispatch.
// stage and fault are codes for the client to translate.
export function dispatchState(ledger,t) {
  const is=(stage,fault=null,actions=[])=>({stage,fault,actions})
  if(ledger.receipt) return is('received')
  if(!ledger.live) return is('replaced')
  if(t.phase==='none') return is('pending',t.fault,['open'])
  if(t.phase==='unsure') return is(t.seen?'fault':'unknown','send_unknown')
  const reopen=t.phase==='opened' ? ['open'] : []
  if(!t.seen) return is('unknown',null,reopen)
  if(t.alive===false) return is('fault','terminal_exited',reopen)
  if(t.alive===null) return is('unknown','terminal_unreachable',reopen)
  const waiting=t.status==='blocked' ? 'awaiting_answer' : null
  if(t.phase==='opened')
    return is('opened',t.fault ?? waiting ?? (t.idle===true ? null : 'not_ready'),t.idle===true && !(t.auto && !t.fault) ? ['send'] : [])
  if(t.status==='error') return is('fault','terminal_error')
  return is(t.ended ? 'ended' : 'sent',waiting)
}

// Nothing is left to decide: a verdict, or a report that it could not be done, without a candidate.
export const settled=j=>!!j.judge || j.receipt?.work==='BLOCKED' && !j.candidate
// What the host itself found on a candidate. Never derived from a receipt.
const outcome=c=>c.reason ? 'skipped' : c.results.every(r=>r.exit===0 && !r.timeout) ? 'passed' : 'failed'
function hostChecks(j,busy) {
  const commands=j.dispatch.checks??[], c=j.check
  const is=(state,done)=>({state,done,ref:c?.id??null,commands})
  return busy ? is(busy.state,busy.done) : c ? is(outcome(c),c.results?.length??0) : is(commands.length ? 'none' : 'undeclared',0)
}

export function projectTask(view,x) {
  const who=a=>a===view.viewer ? 'owner' : a
  const closed=new Set(view.n2.flags.filter(f=>f.status==='done').map(f=>f.ref))
  const live=new Set(view.lines.filter(l=>!l.voided).map(l=>l.job))
  const jobs=new Map(), proposals=new Map(), last={}
  view.history.forEach(e=>{
    const c=e.command
    if(c.kind==='dispatch') jobs.set(c.job,{dispatch:c,candidate:null,receipt:null,judge:null,check:null})
    const j=jobs.get(c.job)
    if(c.kind==='candidate') {j.candidate=c;proposals.set(c.cand,c)}
    if(c.kind==='receipt') j.receipt=c
    if(c.kind==='judge') j.judge={...c,unsigned:e.unsigned}
    if(c.kind==='check') j.check=c
    // Words that never reach the seat do not answer its question.
    if(c.kind==='say' && c.scope!=='aside' && e.actor===view.viewer) {const to=x.to(c.id);if(to) last[to]=e.seq}
  })
  // The dispatch that an owner's message started, and how far those words got: they travel in the packet.
  const byRef=new Map([...jobs.values()].map(j=>[j.dispatch.id,j]))
  const begun=id=>byRef.get(id.replace(/\.say$/,'')) ?? byRef.get(id+'.dispatch') ?? null
  const carried=j=>{
    const {phase}=x.terminal(j.dispatch)
    return j.receipt || phase==='sent' ? 'sent' : phase==='unsure' ? 'unknown' : live.has(j.dispatch.job) ? 'queued' : 'none'
  }
  // Signed by an enrolled device, and by which one. Null where nobody recorded it.
  const signed=e=>({unsigned:e.unsigned??null,device:e.unsigned===false ? e.command.sig?.device??null : null})
  // The newest round of each line. The terminal of any other is one of an earlier round.
  const newest=new Map([...jobs.values()].map(j=>[j.dispatch.line,j.dispatch.job]))
  const accepted=[...jobs.values()].some(j=>j.judge?.verdict==='PASS' && live.has(j.dispatch.job))
  const counterOpen=c=>!closed.has(c.id) && !accepted
  const openCounters=cand=>view.history.filter(e=>e.command.kind==='counter' && e.command.cand===cand &&
    counterOpen(e.command)).map(e=>e.command.id)
  const cards=[], auto=new Set()
  for(const e of view.history) {
    const c=e.command, card={id:c.id,type:c.kind,at:x.at(c.id),by:who(e.actor)}
    const j=jobs.get(c.job)
    if(c.kind==='say' || c.kind==='reply') {
      const b=c.kind==='say' && e.actor===view.viewer ? begun(c.id) : null
      cards.push({...card,type:'message',text:c.text,to:x.to(c.id),mode:c.scope??'main',
        delivery:b ? carried(b) : x.delivery(c.id),dispatch:b?.dispatch.id??null})
    }
    else if(c.kind==='rule') cards.push({...card,rev:c.rev,text:c.text,...signed(e)})
    else if(c.kind==='dispatch') {
      const t=x.terminal(c);if(t.auto) auto.add(c.id)
      const s=dispatchState({receipt:j.receipt,live:live.has(c.job)},t)
      if(live.has(c.job) && x.releasable(c,settled(j))) s.actions=[...s.actions,'release']
      // A seat waits for the owner when its program shows a question, also after its
      // receipt, or when it stopped without one.
      cards.push({...card,seat:c.seat,role:c.role,gen:c.gen,target:c.target??null,earlier:newest.get(c.line)!==c.job,...s,waiting:t.phase!=='none' && t.alive===true && t.status==='blocked' ? 'answer' :
        s.stage==='ended' ? 'stopped' : null,checks:c.role==='dev' ? c.checks??[] : []})
    }
    else if(c.kind==='candidate') {
      const current=live.has(c.job), verdict=j.judge?.verdict??null, stats=x.stats(c), busy=x.checking(c.id)
      cards.push({...card,cand:c.cand,gen:c.gen,dispatch:j.dispatch.id,base:stats.base,seat:c.seat,files:stats.files,adds:stats.adds,dels:stats.dels,
        ...(({dirty,note})=>({dirty,note}))(note(c.text)),
        receipt:j.receipt ? {work:j.receipt.work,text:j.receipt.text} : null, checks:{...hostChecks(j,busy),checkoutAtFinish:x.atFinish?.(j.check?.id)??null},
        counters:view.history.filter(h=>h.command.kind==='counter' && h.command.cand===c.cand).map(h=>h.command.id),
        verdict,judged:j.judge?.id??null,unsigned:j.judge?.unsigned??null,
        actions:!current ? [] : ['counter',
          ...(j.receipt?.work==='DONE' && verdict!=='PASS' ? ['PASS'] : []),
          ...(j.receipt && verdict!=='FAIL' ? ['FAIL'] : []),
          ...(j.receipt && j.dispatch.checks && !busy ? ['check'] : [])]})
    }
    else if(c.kind==='check')
      cards.push({...card,by:'host',cand:c.cand,seat:c.seat,state:outcome(c),checkoutAtFinish:x.atFinish?.(c.id)??null,reason:c.reason??null,start:c.start,results:c.results??[],
        stale:!live.has(c.job) ? 'replaced' : j.check.id!==c.id ? 'rerun' : null})
    // A receipt with a candidate is shown on that candidate. Others stand alone.
    else if(c.kind==='receipt') {if(!j.candidate) cards.push({...card,seat:c.seat,work:c.work,text:c.text})}
    else if(c.kind==='counter') cards.push({...card,cand:c.cand,...place(c.text),open:counterOpen(c)})
    else if(c.kind==='ask')
      cards.push({...card,type:'question',text:c.text,
        open:!e.obsolete && !closed.has(c.id) && !(last[e.actor]>e.seq),actions:[]})
    else if(c.kind==='judge') cards.push({...card,cand:c.cand,verdict:c.verdict,...signed(e),text:c.text})
    else if(typeof c.text==='string') cards.push({...card,text:c.text})
  }
  return {cards,jobs,live,proposals,openCounters,...needs(taskStage(cards,auto),cards)}
}

const needs=(s,cards)=>({...s,needsMe:s.needsMe || cards.some(c=>c.waiting)})
function taskStage(cards,auto) {
  const is=(stage,needsMe)=>({stage,needsMe})
  const dispatches=cards.filter(c=>c.type==='dispatch' && c.stage!=='replaced')
  const candidate=cards.findLast(c=>c.type==='candidate' && c.actions.length)
  if(candidate?.verdict==='PASS') return is('accepted',false)
  if(cards.some(c=>c.type==='question' && c.open)) return is('deciding',true)
  if(candidate?.verdict==='FAIL') return is('returned',true)
  if(candidate?.receipt) return is('deciding',true)
  const dev=dispatches.findLast(d=>d.role==='dev')
  if(!dev) return is('todo',false)
  if(dev.stage==='received') return is('deciding',true) // blocked before any candidate
  // Nothing to do for the owner while the host itself waits for the CLI to be ready.
  const starting=auto.has(dev.id) && dev.stage==='opened' && [null,'not_ready'].includes(dev.fault)
  return is('working',dispatches.some(d=>d.stage==='fault') || !starting && (dev.stage!=='sent' || dev.fault!==null))
}
