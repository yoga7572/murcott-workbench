import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isCommand,typed } from '../seat/driver.mjs'
import { itemKey, mutation, sentAgain } from './lib/session-lib.generated.mjs'
import { createWrites } from './write.mjs'
import { createAnswers } from './answers.mjs'
import { createQueue,isCard,WAITS,WITHDRAWN } from './queue.mjs'
import { modeName,pickOf } from '../agent/options.mjs'
import { runsAfter,runsSince,saidRuns } from '../agent/runs.mjs'
import { COMMANDS,createReads,unavailable } from './read.mjs'
import { createSteps } from './steps.mjs'
import { createPrompts } from './prompts.mjs'
import { openJournal } from './store.mjs'
import { createSaid } from './said.mjs'
import { failureOf,turnEnd } from './ending.mjs'
import { helperBlocks,helperEvent,settleHelpers } from './helpers.mjs'

export const message = (role,text) => ({kind:'message',role,blocks:[{type:'text',text}]})
export const bodyHash = (sessionId,body) => mutation.structuredAgentSessionPayloadFingerprint({
  method:'agentSession.send', sessionId, fields:{body}
})
export const gone = seat => seat.state === 'ended' || seat.hookState === 'ended' || seat.fault === 'terminal_gone'
const helperKey = id => itemKey.agentJournalItemKey({provider:'murcott',clientMessageId:'subagent:'+id})
const LOOK = 300 // between two looks at the CLI's file while it works; a look that finds nothing new is one stat
const REST = 5000 // before a conversation that could not be written down is tried once more
const GONE = 'CLI 的終端結束了，這一回合沒有做完。'
const FRESH = '新的對話從這裡開始；CLI 不記得上面說過的內容。'
const UNREADABLE = '這段對話的紀錄有一部分讀不進來，終端裡的內容不受影響。'
const RAN = '指令已送進終端。CLI 不回報指令的結果，請到終端分頁看。'
const isRunCommand = b => b.status === 'answered' && isCommand(b)
const working = seat => seat.state === 'busy' || seat.state === 'permission'
const keyOf = (seat,id,kind) => JSON.stringify([seat,id,kind])
const clientId = (row,id) => row.origin?.kind === 'session' && row.origin.sessionId === id
  ? row.origin.clientMessageId : row.origin?.kind === 'room' ? row.dedupeKey : null

// The page words the kind itself, from `seatStop`; this is what a reader without it shows.
const FAILED = {usage:'額度用完了，這一回合停在這裡。',timeout:'等模型回應太久，逾時了，這一回合沒有做完。',
  error:'這一回合出錯了，沒有做完。',other:'這一回合沒有做完。'}
// Why the seat stopped for a cause other than its turn's end, which only a look at the terminal settles.
const HALTED = {screen:'這個指令在終端分頁開了一個畫面。看完並在那裡關掉它，再按「重新收話」。',
  unconfirmed:'不確定上一句話有沒有送到 CLI。先到終端分頁看一眼，再按「重新收話」。上一句不會重送。',
  replaced:'CLI 換了一個對話，上一句的結果不明。按「重新收話」後，之後的話會送進新的對話。',
  look:'席位停下來了。先到終端分頁看一眼，再按「重新收話」。'}
const SILENT = 'CLI 重開了一陣子，還沒說它準備好。到終端分頁看一眼它停在哪裡；準備好之後，排著的話會照順序送出。'
const HALT = {panel_open:'screen',event_timeout:'unconfirmed',send_uncertain:'unconfirmed',ambiguous_ack:'unconfirmed',
  delivery_interrupted:'unconfirmed',interrupted_send:'unconfirmed',session_replaced:'replaced'}
// Told elsewhere: by the failed turn's own row, by the message that was not sent, by the CLI's end. The
// next thing the person says is taken then. Lines of a room behind them have no card to tell of them.
const TOLD = new Set(['stop_failure','missing_reply','send_refused'])
const haltOf = (fault,boxes) => !fault || TOLD.has(fault) && (fault === 'stop_failure' || !boxes.some(b => b.status === 'queued' && b.origin?.kind !== 'session'))
  ? null : HALT[fault] ?? 'look'
const failureWords = ({kind,reason}) => FAILED[kind]+(reason ? 'CLI 說：'+reason : 'CLI 沒說原因。')

// `chatOf(id)`: optional. For a conversation whose CLI the host may start again when the person speaks
// to it, { live(), reopen() }; null for any other, whose reads and writes need a seat.
// `permissionOf(id)`: what the person picked, { mode, change(mode) }, or { mode, why } where it cannot be
// changed; null when nobody knows.
export function createSessions({db,driver,seatOf,sessionOf,describeSession,chatOf = () => null,permissionOf = () => null,attachments = null,clock = Date.now,ids = randomUUID}) {
  const store = openJournal(db), steps = createSteps(store), prompts = createPrompts({store,driver,keyOf})
  // Unique positive JSON-safe number, independent of the wall clock and journal cursor.
  const nextFence = () => 1 + createHash('sha256').update(String(ids())).digest().readUIntBE(0,6)
  const host = String(ids()), listeners = new Set()
  const said = createSaid({store,steps,clock,message,endTurn:(...a) => endTurn(...a)})
  const stuck = new Map() // conversation id -> when its last look failed, and the errors told of so far
  let closed = false, timer = null
  function available() { if (closed) throw Error('Session journal closed') }
  function seatFor(id) {
    const key = seatOf(id)
    if (typeof key !== 'string' || sessionOf(key) !== id) return null
    return driver.seats().find(s => s.id === key) ?? null
  }
  function endTurn(s,state,at,outcome) {
    if (!s.turn) return
    steps.closeTurn(s,at,s.turn)
    const row = store.entry(s,s.turn)
    store.set(s,s.turn,{...row.body,state,...(outcome ? {outcome} : {}),...(state === 'unverifiable' ? {} : {completedAt:at})},at)
    s.turn = s.pid = null
  }
  // The CLI went away in the middle of a turn: that has to be said, or the turn only looks unfinished.
  function lost(s,at,why) {
    if (s.turn) store.set(s,JSON.stringify([s.turn,'lost']),{kind:'status',tone:'warning',text:why},at,s.turn)
  }
  // The seat takes messages again: the row that said why it stopped keeps its words and loses its button.
  function takesAgain(s,at) {
    const row = s.stop && store.entry(s,s.stop.key)
    if (row) { const {held:_held,...about} = row.body.seatStop; store.set(s,s.stop.key,{...row.body,seatStop:about},at) }
    s.stop = null
  }
  function helpersChanged(s,changed) {
    for (const h of changed) {
      h.turn ??= s.turn ?? s.parent
      store.set(s,helperKey(h.id),{kind:'message',role:'system',blocks:helperBlocks(h,h.turn ?? 'thread')},h.startedAt,h.turn)
    }
  }
  function reduce(s,e,boxes) {
    const at = e.at, p = e.payload, key = k => keyOf(s.seat,e.id,k)
    helpersChanged(s,helperEvent(s.helpers ??= {},e,s.file?.path))
    s.runs = runsAfter(s.runs,e)
    if (e.disposition === 'followup_submit') s.follow = {pid:e.promptId,turn:s.parent}
    if (steps.observe(s,e)) return
    steps.onStop(s,e)
    switch (e.disposition) {
      case 'session_start': case 'session_end':
        steps.closeAll(s,at)
        if (e.disposition === 'session_end') lost(s,at,'CLI 在這一回合做完之前結束了。')
        endTurn(s,'unverifiable',at); s.parent = null
        if (e.disposition !== 'session_start') break
        s.fence = nextFence(); store.change(s,'frame','',null)
        commands(s,boxes)
        // The CLI does not know what was said above; one that went on with it reports another source.
        if (['startup','clear'].includes(p.source) &&
            store.rows(s).findLast(r => r.body.kind === 'turn' || r.body.text === FRESH)?.body.kind === 'turn')
          store.set(s,key('fresh'),{kind:'status',text:FRESH,
            ...(p.source === 'clear' ? {presentation:'context-cleared'} : {})},at)
        break
      case 'outbox_submit': case 'owner_turn': {
        // An intervening submit is not a receipt for the previous turn.
        endTurn(s,'unverifiable',at); s.parent = null; s.ended = null; takesAgain(s,at)
        const row = e.disposition === 'outbox_submit' && boxes.find(b => b.sessionId === e.sessionId && b.promptId === e.promptId)
        const cid = row && clientId(row,s.id), text = typed(p.prompt)
        const user = cid ? itemKey.agentJournalSubmissionKey(cid) : key('user')
        const hasText = typeof text === 'string' && !text.startsWith('<task-notification>')
        s.turn = key('turn'); s.pid = e.promptId
        if (e.promptId) store.q('INSERT OR IGNORE INTO native_turn VALUES(?,?,?,?)').run(s.seat,e.sessionId,e.promptId,s.turn)
        // Already there since it was typed, but not yet as the beginning of this turn.
        if (hasText) store.set(s,user,spoken(text),at,s.turn,{turnScope:{kind:'turn',turnItemId:s.turn}})
        store.set(s,s.turn,{kind:'turn',turnId:s.turn,state:'running',startedAt:at,
          ...(hasText ? {userItemId:user} : {})},at)
        break
      }
      case 'outbox_stop': case 'owner_stop': case 'followup_stop': {
        const same = s.turn && s.pid === e.promptId, follow = e.disposition === 'followup_stop'
        // The outbox may prove an older Stop after a person opened a newer turn.
        const prior = !same && !follow && e.promptId && store.q('SELECT key FROM native_turn WHERE seat=? AND cli=? AND pid=?')
          .get(s.seat,e.sessionId,e.promptId)?.key
        if (prior) {
          const row = store.entry(s,prior)
          if (row?.body.state === 'unverifiable') store.set(s,prior,{...row.body,state:'completed',completedAt:at},at)
        }
        if (typeof p.last_assistant_message === 'string' && p.last_assistant_message.length && !said.told(s,e))
          store.set(s,key('reply'),message('assistant',p.last_assistant_message),at,follow ? s.parent : same ? s.turn : prior || null)
        if (same) {
          s.parent = e.disposition === 'outbox_stop' ? s.turn : null
          endTurn(s,'completed',at)
        }
        break
      }
      case 'permission':
        if (e.name === 'PermissionRequest') prompts.open(s,e,at)
        break
      // Stopped by the person: from the chat, or with Esc in the terminal.
      case 'interrupt':
        if (!e.promptId || e.promptId === s.pid) endTurn(s,'interrupted',at,'cancellation')
        break
      case 'stop_failure':
        const line = said.failed(s,e)
        s.ended = turnEnd(e,line)
        if (!e.promptId || e.promptId === s.pid) {
          const {kind,reason,resetsAt} = failureOf(p,line), about = {kind,...(reason ? {reason} : {}),...(resetsAt ? {resetsAt} : {})}
          takesAgain(s,at)
          s.stop = {key:key('failure'),seat:s.seat,kind,...(resetsAt ? {resetsAt} : {})}
          store.set(s,s.stop.key,{kind:'status',tone:kind === 'usage' ? 'warning' : 'error',text:failureWords(about),seatStop:{...about,held:true}},at,s.turn)
          endTurn(s,'interrupted',at,'failure')
        }
        break
    }
  }
  // A picture reaches the CLI as the path of its file; the chat shows the picture.
  function spoken(text) {
    const {images,rest} = attachments?.split(text) ?? {images:[],rest:text}
    if (!images.length) return message('user',text)
    return {kind:'message',role:'user',blocks:[...images.map(path => ({type:'image-ref',path})),...(rest ? [{type:'text',text:rest}] : [])]}
  }
  // A command the CLI carries out itself is never reported as a prompt, so its row is written from the
  // outbox. One that began a new conversation needs no pointer to the terminal: that is said already.
  function commands(s,boxes) {
    for (const b of boxes.filter(isRunCommand)) {
      const id = clientId(b,s.id), key = id && itemKey.agentJournalSubmissionKey(id)
      if (!key) continue
      if (!store.entry(s,key)) store.set(s,key,message('user',b.body),b.updatedAt)
      const ran = JSON.stringify([key,'ran'])
      if (!/^\s*\/clear\b/u.test(b.body) && !store.entry(s,ran)) store.set(s,ran,{kind:'status',text:RAN},b.updatedAt)
    }
  }
  // The person had a message in doubt, or one not sent, sent again: the copy carries that message's id and
  // a number. Whoever presses twice asks for the same copy, and gets it once; the message says which copy
  // was the last and whether it is out, or was taken back again.
  function copied(s,id,b) {
    const of = sentAgain.readSentAgainMessageId(id), first = of?.clientMessageId
    if (!of) return
    const now = {copy:of.copy,out:b.status !== 'cancelled' || b.reason !== WITHDRAWN}, last = s.again?.[first]
    if (last && (last.copy > now.copy || isDeepStrictEqual(last,now))) return
    ;(s.again ??= {})[first] = now
    const row = store.receipt(s,first)
    if (row) store.putReceipt(s,{...row,sentAgain:now})
  }
  // `late`: the CLI's file still has something to say about the turn before, so what was typed since
  // must not be written down above it yet. `left`: the seat is no longer the conversation's, so a card that
  // was being typed there is one no longer: the chat keeps it as a message whose outcome comes later.
  function receipts(s,boxes,late = false,left = false) {
    commands(s,boxes)
    let waits = 0
    for (const b of boxes) {
      const id = clientId(b,s.id)
      if (typeof id !== 'string' || !id) continue
      copied(s,id,b)
      const mine = b.origin.kind === 'session' && b.origin.sessionId === s.id, card = isCard(s,b)
      if (card && !left && WAITS[b.status]) {
        writes.admitted(s,b,{clientMessageId:id,fence:b.origin.fence},{messageId:id,position:waits++,state:'waiting'}); continue
      }
      if (card && b.status === 'cancelled' && b.reason === WITHDRAWN) continue // the person took it back
      const old = store.receipt(s,id), again = s.again?.[id]
      // What the CLI reported as submitted has arrived, however its turn ended. For what the person says
      // here only that report counts, where there are hooks to make it; typed is not received.
      const received = mine && (b.promptId || !driver.seats().some(x => x.id === b.seatId && !x.hooks)) ? b.promptId : Number.isSafeInteger(b.turn)
      const state = b.status === 'cancelled' || (b.status === 'failed' && !b.promptId) ? 'rejected' : b.status === 'failed' ? 'accepted'
        : b.status === 'unknown' ? mine && b.promptId ? 'accepted' : 'unknown' : received || isRunCommand(b) ? 'accepted' : 'pending'
      const key = itemKey.agentJournalSubmissionKey(id)
      // Seen in the chat from the moment it is typed, or it would be gone from the page until the CLI
      // reports it; and kept there when it was not delivered.
      if (mine && !b.promptId && ['sending','sent','unknown','failed','cancelled'].includes(b.status) && !(late && ['sending','sent'].includes(b.status)) &&
          (!old || old.dispatchState === 'pending') && !store.entry(s,key)) store.set(s,key,spoken(b.body),b.sendAt ?? b.updatedAt)
      const same = old?.dispatchState === state
      const receipt = {clientMessageId:id,fence:old?.fence ?? (mine ? b.origin.fence : null) ?? s.fence,
        payloadFingerprint:old?.payloadFingerprint ?? (mine ? b.origin.payloadFingerprint : null) ?? bodyHash(s.id,message('user',b.body)),dispatchState:state,
        providerItemId:state === 'accepted' && (b.promptId || isRunCommand(b)) ? key : null,
        reason:state === 'rejected' || state === 'unknown' ? b.reason ?? b.status : null,
        // The page words this kind itself: it was not delivered, send it again. A bare reason it shows as is.
        ...(state === 'rejected' && mine ? {rejection:{kind:'notDelivered'}} : {}),
        // It was a card until now; the page takes that away as this row comes.
        ...(card && state !== 'rejected' ? {queuedMessageId:id} : {}),
        handoverRecorded:true,...(b.sendAt != null ? {handedOverAt:b.sendAt} : {}),
        submittedAt:b.queuedAt,resolvedAt:state === 'pending' ? null : same ? old.resolvedAt : b.updatedAt,
        submittedSequence:old?.submittedSequence ?? s.head+1,...(again ? {sentAgain:again} : {})}
      // Not typed yet and not a card: it is one or the other at the end of the driver's next look.
      if (!mine || b.status !== 'queued') store.putReceipt(s,receipt)
      writes.admitted(s,b,receipt)
    }
  }
  // What was queued for a seat the conversation has since left is settled by that seat's own outbox.
  function late(s,seat) {
    const seats = store.q(`SELECT DISTINCT o.seat FROM operations o JOIN receipts r ON r.sid=o.sid AND r.key=o.op
      WHERE o.sid=? AND o.seat<>? AND json_extract(r.value,'$.dispatchState')='pending'`).all(s.id,seat)
    for (const old of seats) receipts(s,driver.outbox(old.seat),false,true)
  }
  // The conversation as it can be read now. One whose CLI is gone, and can be started again, is at rest.
  function readable(id) {
    if (seatFor(id)) return store.get(id)
    const home = chatOf(id)
    if (!home) return null
    const saved = store.get(id)
    // Seed a readable, empty transcript only for a known personal Home.
    // A missing old seat must never become a new empty conversation.
    if (home.unstarted && !saved?.seat) {
      if (saved?.host === host) return saved
      const ready = { ...(saved ?? blank(id)), host, fence: nextFence(), working: false }
      store.save(ready)
      return ready
    }
    if (!saved?.seat) return null
    return store.tx(() => {
      const s = store.get(id), at = clock(), {head} = s
      lost(s,at,GONE); helpersChanged(s,settleHelpers(s.helpers ??= {},at))
      prompts.settle(s,at,true); endTurn(s,'unverifiable',at)
      if (s.blocked) { store.remove(s,s.blocked); s.blocked = null }
      if (s.working) { s.working = false; store.change(s,'frame','',null) }
      late(s,'')
      // Nobody is there to type what still waits. It stays, and says so.
      const left = driver.outbox(s.seat)
      receipts(s,left); queue.publish(s,driver.seat(s.seat),left)
      if (s.head !== head) store.save(s)
      return s
    })
  }
  // The events of one seat, as far as they can be told. True: one of them waits for the CLI's file.
  function drain(s,seatId,boxes,over) {
    let last = store.offset(seatId)?.last ?? 0, held = false
    while (!held) {
      const events = driver.eventsAfter(seatId,last,256)
      for (const e of events) {
        if (held = !said.before(s,e,over)) break
        reduce(s,e,boxes); last = e.id
      }
      if (events.length < 256) break
    }
    if (!held) said.eat(s,over)
    store.advance(seatId,s.id,last)
    return held
  }
  const blank = id => ({id,epoch:String(ids()),head:0,seat:null,turn:null,pid:null,blocked:null})
  function reconcile(id,seat) {
    return store.tx(() => {
      const pos = store.offset(seat.id)
      if (pos && pos.sid !== id) throw Error('Seat already belongs to another conversation')
      const s = store.get(id) ?? blank(id)
      const initial = s.head
      if (s.host !== host || s.seat !== seat.id) {
        if (s.seat !== seat.id) {
          // No report from the CLI with the newly requested model yet.
          if (chatOf(id)?.modelRestart) s.runs = {}
          if (s.seat) {
            const old = driver.outbox(s.seat)
            drain(s,s.seat,old,true) // nobody comes back to what still waited there
            receipts(s,old,false,true)
          }
          helpersChanged(s,settleHelpers(s.helpers ??= {},clock()))
          steps.closeAll(s,clock())
          prompts.settle(s,clock(),true); endTurn(s,'unverifiable',clock()); s.parent = null
          if (s.blocked) { store.remove(s,s.blocked); s.blocked = null }
          // Another CLI goes on with the conversation; its last turn failed all the same, and the person has
          // not seen to that. What was wrong with the old terminal itself is over with that terminal.
          if (s.stop?.kind) s.stop = {...s.stop,seat:seat.id,carried:true}
        }
        s.host = host; s.seat = seat.id; s.fence = nextFence(); store.change(s,'frame','',null)
      }
      // A conversation written down before this was kept: what its seat has already told is read once more.
      s.runs ??= runsSince((after,n) => driver.eventsAfter(seat.id,after,n),{},pos?.last ?? 0).runs
      const boxes = driver.outbox(seat.id), held = drain(s,seat.id,boxes,gone(seat))
      if (gone(seat)) { lost(s,seat.updatedAt,GONE); helpersChanged(s,settleHelpers(s.helpers ??= {},seat.updatedAt)); steps.closeAll(s,seat.updatedAt); endTurn(s,'unverifiable',seat.updatedAt) }
      if (s.stop && (s.stop.seat !== seat.id || seat.fault !== (s.stop.fault ?? 'stop_failure') && !gone(seat) && !(s.stop.carried && !seat.fault))) takesAgain(s,clock())
      commands(s,boxes) // before the card that says what one of them opened
      prompts.settle(s,seat.updatedAt,gone(seat))
      const halt = gone(seat) || s.stop ? null : haltOf(seat.fault,boxes)
      if (halt) {
        s.stop = {key:keyOf(seat.id,s.head+1,'halt'),seat:seat.id,fault:seat.fault}
        store.set(s,s.stop.key,{kind:'status',tone:'warning',text:HALTED[halt],seatStop:{kind:halt,held:true}},seat.stateSince ?? seat.updatedAt)
      }
      const elsewhere = !gone(seat) && prompts.elsewhere(seat)
      const look = elsewhere ? {text:'這位成員的 CLI 在終端裡等你回答'}
        : queue.startOf(s,seat,boxes) === 'silent' ? {text:SILENT,presentation:'cli-start-unreported'} : null
      if (look) {
        s.blocked ??= keyOf(seat.id,s.head+1,'block')
        store.set(s,s.blocked,{kind:'status',...look,terminalTabId:seat.id},seat.stateSince ?? seat.updatedAt,s.turn)
      } else if (s.blocked) { store.remove(s,s.blocked); s.blocked = null }
      receipts(s,boxes,held); late(s,seat.id); queue.publish(s,seat,boxes)
      const busy = working(seat) || held // what ended the turn is known, but not yet written here
      if (s.working !== busy) { s.working = busy; store.change(s,'frame','',null) }
      if (s.unreadable) { store.remove(s,s.unreadable); s.unreadable = null }
      store.save(s)
      return {s,held}
    })
  }
  // One conversation that cannot be written down takes neither the host nor the others with it. Its
  // transaction is undone, so the next look begins at the same place; the same error is logged once.
  const resting = b => { const past = clock()-b.at; return past >= 0 && past < REST }
  function reconcileAlone(id,seat) {
    const before = stuck.get(id)
    if (before?.failing && resting(before)) return null
    try {
      // The queue goes with the conversation to the seat that has taken it over.
      const left = store.get(id)?.seat
      if (left && left !== seat.id) driver.carry(left,seat.id)
      const now = reconcile(id,seat)
      if (before) before.failing = false
      return now
    } catch (err) {
      const b = before ?? {told:new Set()}, why = String(err?.message ?? err)
      stuck.set(id,Object.assign(b,{failing:true,at:clock()}))
      said.forget(id) // what was read ahead belongs to a place that was undone
      if (!b.told.has(why)) { b.told.add(why); console.error(`murcott chat: conversation ${id} could not be written down: ` + String(err?.stack ?? err)) }
      try { tellUnreadable(id,seat) }
      catch (e) { if (!b.told.has('row')) { b.told.add('row'); console.error('murcott chat: ' + String(e?.message ?? e)) } }
      return null
    }
  }
  function tellUnreadable(id,seat) {
    store.tx(() => {
      const s = store.get(id) ?? {...blank(id),fence:nextFence(),working:false}
      if (s.unreadable) return
      s.unreadable = keyOf(seat.id,s.head+1,'unreadable')
      store.set(s,s.unreadable,{kind:'status',tone:'warning',text:UNREADABLE,seatStop:{kind:'unreadable'}},clock(),s.turn)
      store.save(s)
    })
  }
  // The file grows between two events, and nothing tells of it. Looked at only while a CLI works, or while
  // an event waits for it. Nor does anything tell that a CLI has been too long in starting.
  function lookAgain(watched) {
    clearTimeout(timer); timer = null
    const failing = [...stuck.values()].filter(b => b.failing)
    if (closed || !watched.length && !failing.length) return
    timer = setTimeout(() => {
      timer = null
      if (closed) return
      try { if (failing.some(b => !resting(b)) || watched.some(({s,held}) => held || said.waiting(s) || queue.overdue(s.id))) sync(); else lookAgain(watched) }
      catch (err) { console.error('murcott chat: ' + String(err?.message ?? err)); lookAgain(watched) }
    },watched.length ? LOOK : REST)
    timer.unref?.()
  }
  function sync() {
    available()
    const watched = [], seen = new Set()
    for (const seat of driver.seats()) {
      const id = sessionOf(seat.id)
      if (typeof id !== 'string' || seatOf(id) !== seat.id) continue
      seen.add(id)
      const now = reconcileAlone(id,seat)
      if (!now) continue
      if (now.held || queue.starts(id) || now.s.file && (now.s.working || said.waiting(now.s))) watched.push(now)
    }
    for (const [id,b] of stuck) if (!seen.has(id)) b.failing = false // no seat speaks for it now
    lookAgain(watched)
    for (const fn of [...listeners]) {
      try { fn() } catch { listeners.delete(fn) }
    }
  }
  // Only the options actually changed. A null model or mode requests the CLI's own defaults.
  function renewed({sessionId,seatId,mode,model}) {
    sync()
    store.tx(() => {
      const s = store.get(sessionId)
      if (s?.seat !== seatId) return
      const goesOn = store.rows(s).some(r => r.body.kind === 'turn')
      if (mode !== undefined)
        store.set(s,keyOf(seatId,0,'mode'),{kind:'status',text:'許可模式改成 '+modeName(mode)+'，Claude Code 已用新模式'+(goesOn ? '接續' : '')+'重開。'},clock())
      if (model !== undefined)
        store.set(s,keyOf(seatId,0,'model'),{kind:'status',text:'已用'+(model ? '模型 '+model+' ' : '預設模型')+'接續重開 Claude Code。'},clock())
      store.save(s)
    })
    sync()
  }
  const writes = createWrites({store,seatFor,chatOf,driver,sync,gone,attachments})
  const answers = createAnswers({store,seatFor,chatOf,driver,sync,gone,permissionOf,clock,takesAgain})
  const queue = createQueue({store,seatFor,chatOf,driver,sync,spoken,bodyHash,attachments,once:answers.once,awake:answers.awake,gone,clock})
  const off = driver.subscribe(sync)
  function close() {
    if (closed) return
    closed = true; clearTimeout(timer); off(); listeners.clear(); store.close()
  }
  function options({sessionId}) {
    available(); const seat = seatFor(sessionId)
    if (!seat && !readable(sessionId)) throw unavailable()
    const picked = permissionOf(sessionId), mode = picked && seat?.permissionMode ? pickOf(seat.permissionMode) : null
    return {models:[],modelsKnown:false,acceptsImages:!!attachments,current:{acceptedInputSources:{},...(seat?.model ? {reportedModel:seat.model} : {}),
      runs:saidRuns(store.get(sessionId)?.runs) ?? {},
      // Picked while the CLI was at work: it still runs in the old mode, and is started again when its turn ends.
      ...(picked?.waits && mode ? {runningPermissionMode:mode,permissionModeWaits:true,...(picked.behind ? {permissionModeWaitsBehind:true} : {})} : {}),
      // Nothing picked means the person's own settings decide; then what the CLI reports is what it says.
      ...(picked ? {permissionMode:picked.mode ?? 'own',...(mode ? {reportedPermissionMode:mode} : {})} : {})}}
  }
  // The page asks who holds a chat before it wakes anything in that workspace. The host does, also
  // while the CLI is not running; a session it does not know is refused.
  function handoffStatus({sessionId}) {
    available()
    if (!store.get(sessionId) && !(chatOf(sessionId)?.unstarted && readable(sessionId)))
      throw Object.assign(Error('agent_session_identity_required'),{code:'agent_session_identity_required'})
    return {owner:'native',direction:null,phase:'idle',stage:null,operationId:null}
  }
  // One row whole: where the list shows only the beginning of an input or an output.
  function item({sessionId,itemId}) {
    sync()
    const s = readable(sessionId)
    if (!s) throw unavailable()
    const row = store.entry(s,itemId), full = row && steps.whole(s,row)
    if (row && !full) throw Object.assign(Error('CLI 的對話檔已經不在或被換掉了，完整的輸出讀不到。'),{code:'transcript_gone'})
    return {item:full ?? null}
  }
  // What the chat's box can send to the CLI as a command. The page is told with the conversation too.
  function commandsOf({sessionId}) {
    available()
    if (!store.get(sessionId) && !seatFor(sessionId)) throw unavailable()
    return {commands:COMMANDS}
  }
  // How the last turn of this seat failed, as its row in the chat says it, while that row has its button.
  function stopOf(seatId) {
    const id = sessionOf(seatId), stop = typeof id === 'string' && store.get(id)?.stop
    return stop?.kind && stop.seat === seatId ? {kind:stop.kind,...(stop.resetsAt ? {resetsAt:stop.resetsAt} : {})} : null
  }
  // Whether the CLI of this seat's chat is on its way because the person pressed "Resume". Until its first
  // card is in the terminal that is work, though the seat itself has nothing to tell yet.
  function startsAgain(seatId) {
    const id = sessionOf(seatId)
    return typeof id === 'string' && queue.again(id)
  }
  const modelCatalog = () => ({origin:'unknown'})
  const {once:_once,awake:_awake,...pressed} = answers
  return {send:writes.send,refuse:writes.refuse,...pressed,...queue.actions,commands:commandsOf,options,item,modelCatalog,handoffStatus,renewed,stopOf,startsAgain,...createReads({store,driver,describeSession,permissionOf,seatFor,readable,sessionOf,sync,listeners,clock,startsAgain:queue.again}),sync,close}
}
