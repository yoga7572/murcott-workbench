// Pure projection: ledger view + recorded extras + terminal facts -> the frozen UI JSON.
// No I/O here. A fact nobody established stays null.
const N7=/\nN7 (\{.*\})\s*$/
const PLACE=/\n位置 (\S+?)(?::([1-9][0-9]*))?$/

export function counterText(text,path,line) {
  return path ? text+'\n位置 '+path+(line ? ':'+line : '') : text
}
function place(text) {
  const m=PLACE.exec(text)
  return m ? {text:text.slice(0,m.index),path:m[1],line:m[2]?Number(m[2]):null} : {text,path:null,line:null}
}
function note(text) {
  const m=N7.exec(text)
  if(!m) return {note:text,dirty:null}
  let dirty=null
  try {const v=JSON.parse(m[1]).dirty;if(typeof v==='boolean') dirty=v} catch {}
  return {note:text.slice(0,m.index),dirty}
}

// ledger: {receipt,live}. terminal: what core/dispatch reports for this dispatch.
export function dispatchState(ledger,t) {
  const is=(stage,fault=null,actions=[])=>({stage,fault,actions})
  if(ledger.receipt) return is('已回執')
  if(!ledger.live) return is('已被取代')
  if(t.phase==='none') return is('待派發',t.fault,['open'])
  if(t.phase==='unsure') return is(t.seen?'執行異常':'未知','送出結果不明，請到終端核對；需要重做就重新派工')
  const reopen=t.phase==='opened' ? ['open'] : []
  if(!t.seen) return is('未知',null,reopen)
  if(t.alive===false) return is('執行異常','終端已結束',reopen)
  if(t.alive===null) return is('未知','終端後端沒有回應',reopen)
  if(t.phase==='opened') return is('終端已建立',t.fault ?? (t.status==='blocked' ? '終端正在等你回答' :
    t.idle===true ? null : '等待終端就緒；若出現信任提示，請在終端回答'),t.idle===true ? ['send'] : [])
  if(t.status==='error') return is('執行異常','終端回報錯誤')
  if(t.status==='blocked') return is('已送達','終端正在等你回答')
  return is(t.ended ? '回合結束未回執' : '已送達')
}

export function projectTask(view,x) {
  const who=a=>a===view.viewer ? 'owner' : a
  const closed=new Set(view.n2.flags.filter(f=>f.status==='done').map(f=>f.ref))
  const live=new Set(view.lines.filter(l=>!l.voided).map(l=>l.job))
  const jobs=new Map(), proposals=new Map(), last={}
  view.history.forEach(e=>{
    const c=e.command
    if(c.kind==='dispatch') jobs.set(c.job,{dispatch:c,candidate:null,receipt:null,judge:null})
    const j=jobs.get(c.job)
    if(c.kind==='candidate') {j.candidate=c;proposals.set(c.cand,c)}
    if(c.kind==='receipt') j.receipt=c
    if(c.kind==='judge') j.judge={...c,unsigned:e.unsigned}
    if(c.kind==='say' && e.actor===view.viewer) {const to=x.to(c.id);if(to) last[to]=e.seq}
  })
  const accepted=[...jobs.values()].some(j=>j.judge?.verdict==='PASS' && live.has(j.dispatch.job))
  const counterOpen=c=>!closed.has(c.id) && !accepted
  const openCounters=cand=>view.history.filter(e=>e.command.kind==='counter' && e.command.cand===cand &&
    counterOpen(e.command)).map(e=>e.command.id)
  const cards=[]
  for(const e of view.history) {
    const c=e.command, card={id:c.id,type:c.kind,at:x.at(c.id),by:who(e.actor)}
    const j=jobs.get(c.job)
    if(c.kind==='say' || c.kind==='reply')
      cards.push({...card,type:'message',text:c.text,to:x.to(c.id),mode:c.scope??'main',delivery:'none'})
    else if(c.kind==='rule') cards.push({...card,rev:c.rev,text:c.text})
    else if(c.kind==='dispatch')
      cards.push({...card,seat:c.seat,role:c.role,gen:c.gen,
        ...dispatchState({receipt:j.receipt,live:live.has(c.job)},x.terminal(c))})
    else if(c.kind==='candidate') {
      const current=live.has(c.job), verdict=j.judge?.verdict??null, stats=x.stats(c)
      cards.push({...card,cand:c.cand,base:stats.base,seat:c.seat,files:stats.files,adds:stats.adds,dels:stats.dels,
        ...(({dirty,note})=>({dirty,note}))(note(c.text)),
        receipt:j.receipt ? {work:j.receipt.work,text:j.receipt.text} : null,
        counters:view.history.filter(h=>h.command.kind==='counter' && h.command.cand===c.cand).map(h=>h.command.id),
        verdict,unsigned:j.judge?.unsigned??null,
        actions:!current ? [] : ['counter',
          ...(j.receipt?.work==='DONE' && verdict!=='PASS' ? ['PASS'] : []),
          ...(j.receipt && verdict!=='FAIL' ? ['FAIL'] : [])]})
    }
    // A receipt with a candidate is shown on that candidate. Others stand alone.
    else if(c.kind==='receipt') {if(!j.candidate) cards.push({...card,seat:c.seat,work:c.work,text:c.text})}
    else if(c.kind==='counter') cards.push({...card,cand:c.cand,...place(c.text),open:counterOpen(c)})
    else if(c.kind==='ask')
      cards.push({...card,type:'question',text:c.text,
        open:!e.obsolete && !closed.has(c.id) && !(last[e.actor]>e.seq),actions:[]})
    else if(c.kind==='judge') cards.push({...card,cand:c.cand,verdict:c.verdict,unsigned:e.unsigned,text:c.text})
    else if(typeof c.text==='string') cards.push({...card,text:c.text})
  }
  return {cards,jobs,live,proposals,openCounters,...taskStage(cards)}
}

function taskStage(cards) {
  const is=(stage,needsMe)=>({stage,needsMe})
  const dispatches=cards.filter(c=>c.type==='dispatch' && c.stage!=='已被取代')
  const candidate=cards.findLast(c=>c.type==='candidate' && c.actions.length)
  if(candidate?.verdict==='PASS') return is('已通過',false)
  if(dispatches.some(d=>d.stage==='執行異常')) return is('執行異常',true)
  if(cards.some(c=>c.type==='question' && c.open)) return is('待回答',true)
  if(candidate?.verdict==='FAIL') return is('已退回',true)
  if(candidate?.receipt) return is('待決定',true)
  const dev=dispatches.findLast(d=>d.role==='dev')
  if(!dev) return is('待派工',false)
  if(dev.stage==='已回執') return is('受阻',true)
  return is(dev.stage,dev.stage!=='已送達')
}
