import { brief } from './room.mjs'
import { keyOK, keys, check } from './host-store.mjs'

// Owner-supplied context is data, never shell input. Do not normalize its text.
// Everything Murcott itself writes to a seat is fixed English. The interface
// language must never reach a packet: it would change what an agent reads.
export function packetSpec(o, discussion=false) {
  const fields=['message','requirements','acceptance','worktree','base','checks','opinion']
  if(!discussion && Object.hasOwn(o??{},'limits')) fields.push('limits')
  check(keys(o,fields) && keyOK(o.message))
  const str=s=>typeof s==='string' && s.trim() && s.length<=32768
  if(fields.includes('limits')) check(str(o.limits))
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
    ...h.filter(e=>e.command.kind==='counter' && e.command.cand===cand && !e.redacted && !closed.has(e.command.id)),
    // A redo needs the owner's reason, even when no counterexample was filed.
    d?.role==='dev' && h.findLast(e=>e.command.kind==='judge' && e.command.cand===cand && !e.redacted &&
      e.command.verdict==='FAIL')
  ].filter(Boolean) : []
  const now=evidence(current), before=evidence(previous)
  // A redo can take more than two attempts. Keep a still-open finding even when
  // neither of the last two commits is the one it was first raised against.
  const earlier=d?.role==='dev' ? h.filter(e=>e.command.kind==='counter' && !e.redacted &&
    !closed.has(e.command.id) && e.command.cand!==current && e.command.cand!==previous) : []
  const asks=h.filter(e=>e.command.kind==='ask' && !e.obsolete && !e.redacted &&
    !closed.has(e.command.id) && !by(e.command.ref)?.obsolete)
  const fmt=e=>!e ? '(original not available)' : '['+e.command.id+'] '+
    (e.command.kind==='judge' ? 'Returned by the owner: ' : '')+(e.actor===p.owner ? e.command.text : e.actor+':\n'+quote(e.command.text))
  const ids=new Set([message,original,rule,...now,...before,...earlier,...asks].filter(Boolean).map(e=>e.command.id))
  ids.add(wake.ref)
  // A requirement that is a whole acceptance, or its whole first line, adds nothing. Say it
  // once; compare only, never rewrite what is kept. A part of a line may be the owner's own
  // choice of words, so it stays.
  const heads=new Set(s.acceptance.flatMap(a=>[a.trim(),a.trim().split(/[\r\n]/)[0].trim()]))
  const criteria=[...s.requirements.filter(r=>!heads.has(r.trim())),...s.acceptance]
  const metadata=d ? d.role+' / '+d.job+' / '+d.seat : 'discussion / '+wake.seat
  const blocks=[
    ["Owner's original words",fmt(original)],
    ['Current ruling',rule ? 'v'+view.revision+(rule.unsigned?' (unsigned)':'')+'\n'+fmt(rule) : '(no ruling available)'],
    ['Requirements and acceptance criteria',criteria.join('\n')],
    ['Your role, checkout and base',[metadata,s.worktree,s.base??'(none)','Addressed message: '+fmt(message)].join('\n')],
    ...(s.limits ? [['Work boundaries',s.limits]] : []),
    ['Candidate, open counterexamples and questions',[now.length?'Current candidate '+current:'(no candidate yet)',...now.map(fmt),
      ...(before.length?['Previous candidate '+previous,...before.map(fmt)]:[]),
      ...earlier.map(e=>'Still open from '+e.command.cand+' '+fmt(e)),...asks.map(fmt)].join('\n')],
    ['Required checks',s.checks.join('\n')],
    ["Dispatcher's opinion (open to challenge)",s.opinion],
    ['How to read more','murcott get '+s.message+'\nmurcott search <words>\nmurcott ask <question>\nWrite in the language of the owner\'s original words.']
  ]
  return {ids,text:blocks.map(([title,body])=>'## '+title+'\n'+body).join('\n\n')+'\n'}
}
