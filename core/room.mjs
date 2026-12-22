import { indexed } from './ledger-index.mjs'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { init, append, show, event, PROTOCOL } from './ledger.mjs'

export const DEMO_PROJECT = 'demo'

// The desktop launcher flattens core files beside the panel catalog; the
// repository CLI uses that same catalog from mods. Keep the CLI's default labels.
const stagedCatalog = new URL('./locale.mjs', import.meta.url)
const { panelStrings } = await import((existsSync(stagedCatalog)
  ? stagedCatalog : new URL('../mods/workbench/locale.mjs', import.meta.url)).href)
const ui = panelStrings()
const row = ({actor, command:c, obsolete, cand, job, line, revision, dispatchRevision,
  commissioned, predatesRule, dispatchPredatesRule, redacted, unsigned}) => ({
  id:c.id, actor, kind:c.kind, scope:c.scope ?? null, label:ui.kind[c.scope==='aside' ? 'aside' : c.kind] +
    (unsigned === true ? '（' + ui.unsigned + '）' : ''), unsigned,
  cand, job, line, revision, dispatchRevision, commissioned, predatesRule, dispatchPredatesRule,
  obsolete, redacted, verdict:c.verdict ?? null, work:c.work ?? null,
  ref:c.ref ?? null, text:redacted ? null : c.text ?? (c.seat && c.job ? c.seat + ' · ' + c.job : null)
})
function checkView(state, viewer) {
  if (typeof viewer !== 'string' || !viewer.trim() || state?.viewer !== viewer ||
      state.protocol !== PROTOCOL) throw Error('matching projected viewer required')
}
export function brief(state, viewer) {
  if (arguments.length!==2) throw Error('brief requires state and viewer')
  checkView(state,viewer)
  const {history, ...facts} = state
  const records = new Map(history.map(e=>[e.command.id,e]))
  const get = id => records.has(id) ? row(records.get(id)) : null
  const root = history.find(e=>e.command.kind==='rule')
  let source = root && get(root.command.ref)
  while (source?.ref) source = get(source.ref)
  const active = history.filter(e=>!e.obsolete)
  const proposal = active.find(e=>e.command.kind==='candidate' && e.job===state.assignment)
  const counters = history.filter(e=>e.command.kind==='counter').map(row)
  const current = counters.filter(r=>r.cand===state.candidate && !r.obsolete)
  // Arrays (not object properties) allow candidates such as "__proto__".
  const others = new Map()
  for (const r of counters) if (r.cand!==state.candidate) {
    if (!others.has(r.cand)) others.set(r.cand, [])
    others.get(r.cand).push(r)
  }
  const reviewJobs = new Set(history.filter(e=>e.command.kind==='dispatch' &&
    e.command.role==='review').map(e=>e.job))
  const dispatches = new Map(history.filter(e=>e.command.kind==='dispatch').map(e=>[e.job,e]))
  const lines = facts.lines.map(l=>({...l,unsigned:dispatches.get(l.job)?.unsigned ?? null}))
  const lastFailure = history.findLast(e=>e.command.kind==='judge' && e.command.verdict==='FAIL')
  return { ...facts, lines, original:source ?? null, currentRule:get(state.rule),
    proposal:proposal ? row(proposal) : null, report:get(state.receipt), review:get(state.decision),
    counterexamples:current, reviewerCounterexamples:current.filter(r=>r.commissioned),
    otherCounterexamples:current.filter(r=>!r.commissioned),
    obsoleteCurrentCounterexamples:counters.filter(r=>r.cand===state.candidate && r.obsolete),
    byOtherCandidate:[...others].map(([candidate,items])=>({candidate,
      reviewerCounterexamples:items.filter(r=>r.commissioned),
      otherCounterexamples:items.filter(r=>!r.commissioned)})),
    reviewReceipts:history.filter(e=>e.command.kind==='receipt' &&
      reviewJobs.has(e.job)).map(row),
    questions:active.filter(e=>e.command.kind==='ask' && !records.get(e.command.ref)?.obsolete).map(row),
    previousFailure:lastFailure?.obsolete ? row(lastFailure) : null }
}
export function search(state, viewer, query='', limit=25) {
  if (arguments.length<2 || arguments.length>4) throw Error('search requires state and viewer [,query [,limit]]')
  checkView(state,viewer)
  if ((arguments.length===4 && arguments[3]===undefined) ||
      !Number.isSafeInteger(limit) || limit<=0) throw Error('limit must be a positive integer')
  if (typeof query!=='string') throw Error('query must be text')
  const needle=query.trim().toLowerCase()
  const matches=state.history.map(e=>indexed(e,row,ui.kind[e.command.kind]))
    .filter(i=>i.terms.some(v=>v.includes(needle)))
  const messages=matches.slice(-limit).reverse().map(i=>i.message)
  return {protocol:PROTOCOL, total:matches.length,shown:messages.length,limit,
    truncated:matches.length>messages.length,messages}
}

export function demo(dir) {
  if (arguments.length!==1) throw Error('demo requires dir')
  init(dir, DEMO_PROJECT, 'product')
  const put = (id, kind, fields, who='product') =>
    append(dir, DEMO_PROJECT, who, { task:'export', id, kind, ...fields })
  const job = { rev:1, gen:1, job:'dev-1', seat:'developer' }
  const build = { ...job, cand:'csv-v1' }
  const audit = { rev:1, gen:1, job:'review-1', seat:'reviewer', cand:'csv-v1' }
  put('q1','say',{ scope:'main', text:'把本月订单导出成 CSV，收件人的手机号要脱敏。' })
  put('r1','rule',{ prev:0, rev:1, void:[], ref:'q1', text:'只保留手机号末四位，短号码全部隐藏。' })
  put('job1','dispatch',{ ...job, line:'build', role:'dev' })
  put('c1','candidate',{ ...build, ref:'job1', text:'导出预览已生成，候选 csv-v1。' },'developer')
  put('done1','receipt',{ ...build, work:'DONE', text:'完成导出，普通手机号只显示末四位。' },'developer')
  put('audit1','dispatch',{ rev:1, gen:1, job:'review-1', seat:'reviewer', line:'check', role:'review', target:'csv-v1' })
  put('ex1','counter',{ ...audit, ref:'done1', text:'输入 123，导出的 CSV 仍然显示 123。' },'reviewer')
  put('audited1','receipt',{ ...audit, work:'DONE', text:'复核完成，发现一个反例。' },'reviewer')
  put('j1','judge',{ ...build, ref:'ex1', receipt:'done1', verdict:'FAIL', text:'短号码仍可见。用 123 和空值复验，确认不会泄露。' })
  put('ask1','ask',{ ref:'ex1', text:'历史导出文件是否也需要重新生成？' },'reviewer')
}

// The local panel can post discussion only. This is not an authentication
// boundary. Do not grant untrusted processes access to the database.
// Fixed arities keep a search term or note from being mistaken for an identity.
const usage = 'usage: demo DIR | brief DIR PROJECT TASK VIEWER | view DIR PROJECT TASK TERM VIEWER | note DIR PROJECT TASK TEXT VIEWER | get DIR PROJECT TASK EVENT_ID VIEWER'
export function room(op,dir,project,task,...tail) {
  const argc = {demo:2, brief:5, get:6, note:6, view:6}
  if (!Object.hasOwn(argc,op) || arguments.length!==argc[op]) throw Error(usage)
  if (op==='demo') { demo(dir); return {protocol:PROTOCOL,initialized:true,project:DEMO_PROJECT} }
  const viewer=tail.at(-1), term=tail[0]
  if (typeof viewer!=='string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(viewer)) throw Error('viewer required')
  if (op==='get') return event(dir,project,task,term,viewer)
  if (op==='note') {
    if (typeof term!=='string' || !term.trim() || term.length>2000) throw Error('message length must be 1–2000')
    append(dir,project,viewer,{ task,kind:'say',scope:'aside',text:term,id:randomUUID() })
  }
  const state = show(dir,project,task,viewer)
  if (op==='brief') return brief(state,viewer)
  return {brief:brief(state,viewer),...search(state,viewer,op==='view' ? term : '')}
}
// Node 24 point releases without import.meta.main need a canonical path check.
// Keep this local: the desktop stage copies this file without a CLI helper.
const isMain=import.meta.main ?? (()=>{
  if(!process.argv[1]) return false
  try {
    return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))
  } catch { return false }
})()
if(isMain) {
  try { console.log(JSON.stringify(room(...process.argv.slice(2)))) }
  catch (e) { console.error(e.message); process.exitCode=1 }
}
