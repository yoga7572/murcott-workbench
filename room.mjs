import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { init, append, show, event } from './ledger.mjs'

export const DEMO_PROJECT = 'demo'

const labels = {
  say: '消息', reply: '回复', rule: '裁决', dispatch: '派单', candidate: '候选',
  receipt: '回执', counter: '反例', ask: '请本人判断', judge: '验收'
}
const row = ({ actor, command: c, obsolete }) => ({
  id: c.id, actor, kind: c.kind, label: c.scope === 'aside' ? '旁问' : labels[c.kind],
  ref: c.ref, text: c.text ?? (c.seat + ' · ' + c.job), obsolete
})

// Critical records are never selected by recency or free-text similarity.
// A quote is attributable to its speaker. A decision has a separate author.
export function brief(state) {
  const {history, ...facts} = state
  const records = new Map(history.map(e => [e.command.id, e]))
  const get = id => records.has(id) ? row(records.get(id)) : null
  const decision = get(state.rule)
  const root = history.find(e => e.command.kind === 'rule')
  let source = root && get(root.command.ref)
  while (source?.ref) source = get(source.ref)
  const active = history.filter(e => !e.obsolete)
  const proposal = active.find(e => e.command.kind === 'candidate' && e.command.job === state.assignment)
  const dispatches = new Map(history.filter(e => e.command.kind === 'dispatch')
    .map(e => [e.command.job, e.command]))
  // Commissioned: filed by the review seat of a dispatch on that candidate.
  const commissioned = ({ actor, command: c }) =>
    dispatches.get(c.job)?.role === 'review' && dispatches.get(c.job).seat === actor
  const counters = active.filter(e => e.command.kind === 'counter')
  const questions = active.filter(e => e.command.kind === 'ask' &&
    !records.get(e.command.ref)?.obsolete).map(row)
  const lastFailure = history.findLast(e => e.command.kind === 'judge' && e.command.verdict === 'FAIL')
  const review = get(state.decision)
  return {
    ...facts, original: source ?? null, currentRule: decision,
    proposal: proposal ? row(proposal) : null, report: get(state.receipt),
    review: review && { ...review, predatesRule: state.decisionPredatesRule },
    counterexamples: counters.map(row),
    reviewerCounterexamples: counters.filter(commissioned).map(row),
    otherCounterexamples: counters.filter(e => !commissioned(e)).map(row),
    questions,
    previousFailure: lastFailure?.obsolete ? row(lastFailure) : null
  }
}

// Keyword search. Ranked by recency and truncated; use `get` for a record
// whose id is known.
export function search(state, query='', limit=25) {
  const needle = query.trim().toLowerCase()
  const matches = state.history.filter(({actor,command:c}) =>
    [actor,labels[c.kind],...Object.values(c)].some(v => String(v).toLowerCase().includes(needle)))
  const messages = matches.slice(-limit).reverse().map(row)
  return { total: matches.length, shown: messages.length, limit,
    truncated: matches.length > messages.length, messages }
}

export function demo(dir) {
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
  put('j1','judge',{ ...build, ref:'ex1', receipt:'done1', verdict:'FAIL', text:'短号码仍可见。用 123 和空值复验，确认不会泄露。' })
  put('ask1','ask',{ ref:'ex1', text:'历史导出文件是否也需要重新生成？' },'reviewer')
}

// The local panel can post discussion only. This is not an authentication
// boundary. Do not grant untrusted processes access to the database.
// brief/get take an optional VIEWER seat (default: the owner's full view).
export function room(op,dir,project,task,term='') {
  if (op==='demo') { demo(dir); return { initialized:true, project:DEMO_PROJECT } }
  if (!['view','note','brief','get'].includes(op)) throw Error('unknown operation')
  if (op==='get') return event(dir,project,task,term)
  if (op==='note') {
    if (!term.trim() || term.length>2000) throw Error('message length must be 1–2000')
    append(dir,project,'panel',{ task, kind:'say', scope:'aside', text:term, id:randomUUID() })
  }
  if (op==='brief') return brief(show(dir,project,task,term || undefined))
  const state = show(dir,project,task)
  return { brief:brief(state), ...search(state, op==='view' ? term : '') }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const args = process.argv.slice(2)
    if (args[0]!=='demo' && args.length<4)
      throw Error('usage: demo DIR | brief DIR PROJECT TASK [VIEWER] | view DIR PROJECT TASK [TERM] | note DIR PROJECT TASK TEXT | get DIR PROJECT TASK EVENT_ID')
    console.log(JSON.stringify(room(...args)))
  }
  catch (e) { console.error(e.message); process.exitCode=1 }
}
