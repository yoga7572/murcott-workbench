import { brief } from './room.mjs'
import { keyOK, keys, check } from './host-store.mjs'

// Owner-supplied context is data, never shell input. Do not normalize its text.
export function packetSpec(o, discussion=false) {
  const fields=['message','requirements','acceptance','worktree','base','checks','opinion']
  check(keys(o,fields) && keyOK(o.message))
  const str=s=>typeof s==='string' && s.trim() && s.length<=32768
  for(const k of ['requirements','acceptance','checks'])
    check(Array.isArray(o[k]) && o[k].length<=64 && (discussion || o[k].length) && o[k].every(str))
  check(typeof o.opinion==='string' && o.opinion.length<=32768 && str(o.worktree) &&
    (discussion && o.base===null || typeof o.base==='string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(o.base)))
  return Object.fromEntries(fields.map(k=>[k,o[k]]))
}
// Seat text is quoted line by line, so it cannot open a packet section and pass
// for the owner's ruling. Split on every break a reader might honor.
const quote=s=>s.split(/\r\n|[\n\v\f\r\x85\u2028\u2029]/).map(l=>'> '+l).join('\n')
// Candidates one dispatch is about. A development dispatch follows its own line:
// what it delivered or explicitly reuses, then what the line delivered before it.
function subjects(h,d) {
  if(d.role==='review') return {current:d.target,previous:null}
  const made=new Map(h.filter(e=>e.command.kind==='candidate').map(e=>[e.command.job,e.command.cand]))
  const current=made.get(d.job) ?? d.reuse ?? null
  const earlier=h.map(e=>e.command).filter(c=>c.kind==='dispatch' && c.line===d.line && c.gen<d.gen)
    .sort((a,b)=>b.gen-a.gen).map(c=>made.get(c.job))
  return {current,previous:earlier.find(cand=>cand && cand!==current) ?? null}
}
export function packetParts(p,view,wake) {
  const s=JSON.parse(wake.spec), b=brief(view,wake.seat), h=view.history
  const by=id=>h.find(e=>e.command.id===id && !e.redacted)
  const message=by(s.message)
  check(message && typeof message.command.text==='string',403,'message unavailable')
  const d=wake.k==='job' ? by(wake.ref)?.command : null
  check(wake.k!=='job' || d?.kind==='dispatch',403)
  const rule=by(view.rule)
  const original=b.original?.actor===p.owner ? by(b.original.id) : null
  check(!d || (rule?.command.kind==='rule' && original && typeof original.command.text==='string'),
    403,'required source unavailable')
  const {current,previous}=d ? subjects(h,d) : {current:b.candidate,previous:null}
  const closed=new Set(p.closed ?? [])
  // Open means not closed by the owner. A replaced candidate's counterexamples
  // are obsolete for the current summary, yet are exactly what a redo must fix.
  const evidence=cand=>cand ? [
    h.findLast(e=>e.command.kind==='candidate' && e.command.cand===cand && !e.redacted),
    ...h.filter(e=>e.command.kind==='counter' && e.command.cand===cand && !e.redacted && !closed.has(e.command.id))
  ].filter(Boolean) : []
  const now=evidence(current), before=evidence(previous)
  const asks=h.filter(e=>e.command.kind==='ask' && !e.obsolete && !e.redacted &&
    !closed.has(e.command.id) && !by(e.command.ref)?.obsolete)
  const fmt=e=>!e ? '（无可见原件）' : '['+e.command.id+'] '+
    (e.actor===p.owner ? e.command.text : e.actor+'：\n'+quote(e.command.text))
  const ids=new Set([message,original,rule,...now,...before,...asks].filter(Boolean).map(e=>e.command.id))
  ids.add(wake.ref)
  const metadata=d ? d.role+' / '+d.job+' / '+d.seat : 'discussion / '+wake.seat
  const blocks=[
    ['本人原话',fmt(original)],
    ['现行裁决全文与版本',rule ? 'v'+view.revision+(rule.unsigned?'（未经确认装置签署）':'')+'\n'+fmt(rule) : '（无可见裁决）'],
    ['对应的 R 与 AC 原文',[...s.requirements,...s.acceptance].join('\n')],
    ['你的角色、工作树、基准提交',[metadata,s.worktree,s.base??'（无）','本次点名消息：'+fmt(message)].join('\n')],
    ['当前候选与未结反例、问题',[now.length?'当前候选 '+current:'（无可见候选）',...now.map(fmt),
      ...(before.length?['上一代候选 '+previous,...before.map(fmt)]:[]),...asks.map(fmt)].join('\n')],
    ['必跑的验证命令',s.checks.join('\n')],
    ['派单者意见（可推翻）',s.opinion],
    ['怎么取回更多','murcott get '+s.message+'\nmurcott search <词>\nmurcott ask <问题>']
  ]
  return {ids,text:blocks.map(([title,body])=>'## '+title+'\n'+body).join('\n\n')+'\n'}
}
