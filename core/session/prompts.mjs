// The cards of a conversation: what the CLI asks the person, and what became of it. The seat driver
// keeps the request itself; a card only shows it, and is written once more when it is over.
import { questionsOf } from '../seat/asks.mjs'
import { gist,lines,plain,worded } from '../agent/plain.mjs'

const PENDING = {state:'pending',resolvedBy:null,selectedOptionId:null,resolvedAt:null}
const over = (state,at,more = {}) => ({...PENDING,state,resolvedAt:at,...more})
const IN_TERMINAL = '請在這位成員的終端分頁回答。'
const DETAIL = 32_768
// Labels, ids and intents the page knows and puts into the person's language; it shows others as they are.
const ALLOW = {id:'allow',label:'Allow',intent:'allow_once'}
const SESSION = {id:'allowForSession',label:'Allow for this session',intent:'allow_always'}
const DENY = {id:'deny',label:'Deny',intent:'reject_once'}
const TERMINAL = {id:'terminal',label:'改到終端回答'}
const ELSEWHERE = {id:'answeredInTerminal',label:'已在終端處理'} // only ever a record, never a choice
const CONTINUE = {id:'continue',label:'繼續'}

// The whole request in words, or, where it is too long for a card, every part of it cut and the cut said
// out loud: what is allowed must not look shorter than it is. A command stands alone in `detail`, since
// that is what would run; what else came with it is `more`, its description first.
function detailOf(input) {
  const said = v => {
    if (typeof v?.command !== 'string' || !v.command.trim()) return {detail:plain(v) || null,more:''}
    const {command,description,...rest} = v, told = typeof description === 'string'
    return {detail:command,more:[told ? description.trim() : '',lines(told ? rest : {...rest,description})].filter(Boolean).join('\n')}
  }
  const size = t => (t.detail?.length ?? 0)+t.more.length
  const whole = said(input)
  if (size(whole) <= DETAIL) return {...whole,left:0}
  for (let room = DETAIL/2; ; room = Math.floor(room/2)) {
    let left = 0
    const cut = said(JSON.parse(JSON.stringify(input,(_k,v) => {
      if (typeof v !== 'string' || v.length <= room) return v
      const head = v.slice(0,room).replace(/[\ud800-\udbff]$/,'')
      left += v.length-head.length
      return head+'…（後面還有 '+(v.length-head.length)+' 字）'
    })))
    if (size(cut) <= DETAIL*2) return {...cut,left}
    if (room < 64) {
      const all = [whole.detail,whole.more].filter(Boolean).join('\n')
      return {detail:all.slice(0,DETAIL)+'…',more:'',left:all.length-DETAIL}
    }
  }
}
function approval(ask) {
  const {detail,more,left} = detailOf(worded(ask.tool,ask.input)), waits = ask.waiting === 1, preview = gist(ask.tool,ask.input)
  const said = [ask.agentId ? '子代理'+(ask.agentType ? '（'+ask.agentType+'）' : '')+'的請求。' : '',
    left ? '內容太長，這裡少顯示 '+left+' 字；要看全文請改到終端回答。' : '', waits ? '' : IN_TERMINAL].filter(Boolean).join('')
  const description = [more,said].filter(Boolean).join('\n')
  return {kind:'approval',title:!ask.tool ? '許可請求' : ask.waiting === null ? ask.tool : 'Allow '+ask.tool+'?',
    ...(ask.tool ? {toolName:ask.tool} : {}),detail,...(preview ? {preview} : {}),...(description ? {description} : {}),
    ...(waits ? {declineFeedback:true} : {}),
    options:waits ? [ALLOW,...(ask.rules.length ? [SESSION] : []),DENY,TERMINAL].map(o => ({...o})) : [],resolution:{...PENDING}}
}
function question(ask) {
  const all = questionsOf(ask.input).map(q => ({id:q.id,question:q.question,...(q.header ? {header:q.header} : {}),
    options:q.options.map(o => ({id:o.id,label:o.label,...(o.description ? {description:o.description} : {})})),
    multiSelect:q.multiSelect,freeTextQuestionId:q.id,skippable:true}))
  const single = all.length === 1 && !all[0].multiSelect
  return {kind:'question',question:all[0].question,options:single ? all[0].options : [],...(single ? {freeTextQuestionId:all[0].id} : {}),
    questions:all,resolution:{...PENDING}}
}
const card = ask => ask.kind === 'question' && ask.waiting === 1 && questionsOf(ask.input) ? question(ask) : approval(ask)

const NO_WAIT = '終端已不再等待；'
function ending(ask,at) {
  const o = ask?.outcome
  switch (o?.kind) {
    case 'allow': case 'allowForSession': return {resolution:over('resolved',o.at,{selectedOptionId:o.kind})}
    case 'deny': return {resolution:over('resolved',o.at,{selectedOptionId:'deny',...(o.feedback?.trim() ? {feedback:o.feedback.trim()} : {})})}
    case 'answers': return {resolution:over('resolved',o.at,{selectedOptionId:o.given.length === 1 ? o.given[0].optionIds[0] ?? null : null,answers:o.given,delivered:true})}
    case 'dismiss': return {resolution:over('cancelled',o.at,{cancelCause:'dismissed'})}
    case 'stopped': return {resolution:over('cancelled',o.at,{cancelCause:'turnEnded'})}
    // The row leads back to the tab it was moved to.
    case 'terminal': return ask.state === 'open' ? {terminalTabId:ask.seatId,resolution:over('resolved',o.at,{selectedOptionId:'terminal'})}
      : {description:NO_WAIT+'未觀測到選項或回答者。',options:[{...ELSEWHERE}],resolution:over('resolved',o.at,{selectedOptionId:ELSEWHERE.id})}
    default: return {description:NO_WAIT+'結果未知。',resolution:over('cancelled',o?.at ?? at,{cancelCause:'agentEnded'})}
  }
}

// Why the host stopped typing into a CLI, for the cases only a look at its terminal can settle.
const STUCK = {
  panel_open:['這個指令在終端分頁開了一個畫面','看完並在終端分頁關掉它之後，按「繼續」。'],
  event_timeout:['CLI 一直沒有回報收到上一句話','請到終端分頁看一眼它停在哪裡，再按「繼續」。上一句不會重送。'],
  send_uncertain:['不確定上一句話有沒有打進終端','請到終端分頁看一眼，再按「繼續」。上一句不會重送。'],
  ambiguous_ack:['不確定上一句話有沒有打進終端','請到終端分頁看一眼，再按「繼續」。上一句不會重送。'],
  interrupted_send:['Murcott 在送出途中關閉過','請到終端分頁看一眼上一句有沒有打進去，再按「繼續」。上一句不會重送。'],
  session_replaced:['CLI 換了一個會話','上一句的結果不明。按「繼續」後，之後的話會送進新的會話。'],
  turn_gap:['終端裡多跑了別的回合','上一句的回覆對不上。按「繼續」後照常收話。']
}
const KNOWN_OVER = new Set(['stop_failure','missing_reply','send_refused'])
const stuckText = (fault,queued) => fault === 'terminal_gone' || fault === 'session_ended' || (KNOWN_OVER.has(fault) && !queued) ? null
  : KNOWN_OVER.has(fault) ? ['後面排隊的話還沒送出','上一個回合沒有正常結束。按「繼續」送出排隊的話，或直接再說一句。']
  : STUCK[fault] ?? ['席位停下來了','請到終端分頁看一眼，再按「繼續」。']

export function createPrompts({store,driver,keyOf}) {
  const revise = (s,key,at,patch) => { const old = store.entry(s,key); if (old) store.set(s,key,{...old.body,...patch},at) }
  // A request was reported.
  function open(s,e,at) {
    const ask = e.payload._ask && driver.ask(e.payload._ask)
    if (!ask) return
    const key = keyOf(s.seat,e.id,'approval')
    ;(s.asks ??= {})[key] = ask.id
    store.set(s,key,card(ask),at,s.turn ?? s.parent)
  }
  // Bring the open cards to what the driver knows now. `gone`: there is nobody left to ask.
  function settle(s,at,gone = false) {
    if (s.approval) { revise(s,s.approval,at,ending(null,at)); s.approval = null }
    for (const [key,id] of Object.entries(s.asks ?? {})) {
      const ask = driver.ask(id), row = store.entry(s,key)
      if (gone || ask?.state !== 'open' || ask.outcome?.kind === 'terminal') {
        const end = ending(gone && ask?.state === 'open' ? null : ask,at)
        // A question keeps its own choices; which one was taken in the terminal is not known here.
        if (row.body.kind === 'question') {
          delete end.description; delete end.options; delete end.terminalTabId
          if (end.resolution.selectedOptionId === ELSEWHERE.id) end.resolution.selectedOptionId = null
        }
        revise(s,key,end.resolution.resolvedAt,end)
      } else if (row.body.kind === 'question') {
        if (ask.waiting === 1) continue
        revise(s,key,at,{resolution:over('cancelled',at,{cancelCause:'restarted'})}) // the screen has it now
      } else { store.set(s,key,card(ask),at); continue }
      delete s.asks[key]
    }
  }
  // Something is asked in the terminal and there is no card for it to be answered on.
  const elsewhere = seat => seat.state === 'blocked' || driver.asks(seat.id)
    .some(a => a.outcome?.kind === 'terminal' || (a.kind === 'question' && a.waiting === 0))
  function stuck(s,seat,boxes,at) {
    const text = seat && seat.fault && stuckText(seat.fault,boxes.some(b => b.status === 'queued'))
    if (s.stuck && (!text || s.stuck.fault !== seat.fault)) {
      revise(s,s.stuck.key,at,{resolution:seat && !text ? over('resolved',at,{selectedOptionId:'continue'}) : over('cancelled',at,{cancelCause:'agentEnded'})})
      s.stuck = null
    }
    if (!text || s.stuck) return
    s.stuck = {key:keyOf(seat.id,s.head+1,'stuck'),fault:seat.fault}
    store.set(s,s.stuck.key,{kind:'approval',title:text[0],description:text[1],detail:null,options:[{...CONTINUE}],resolution:{...PENDING}},seat.stateSince ?? at)
  }
  return {open,settle,elsewhere,stuck}
}
