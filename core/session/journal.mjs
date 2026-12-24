import { createHash, randomUUID } from 'node:crypto'
import { typed } from '../seat/driver.mjs'
import { itemKey, mutation } from './lib/session-lib.generated.mjs'
import { createWrites } from './write.mjs'
import { createAnswers } from './answers.mjs'
import { modeName,pickOf } from '../agent/options.mjs'
import { runsAfter,runsSince,saidRuns } from '../agent/runs.mjs'
import { createReads,unavailable } from './read.mjs'
import { createSteps } from './steps.mjs'
import { createPrompts } from './prompts.mjs'
import { openJournal } from './store.mjs'
import { createSaid } from './said.mjs'
import { failureOf } from './ending.mjs'
import { helperBlocks,helperEvent,settleHelpers } from './helpers.mjs'

export const message = (role,text) => ({kind:'message',role,blocks:[{type:'text',text}]})
export const bodyHash = (sessionId,body) => mutation.structuredAgentSessionPayloadFingerprint({
  method:'agentSession.send', sessionId, fields:{body}
})
export const gone = seat => seat.state === 'ended' || seat.hookState === 'ended' || seat.fault === 'terminal_gone'
const helperKey = id => itemKey.agentJournalItemKey({provider:'murcott',clientMessageId:'subagent:'+id})
const LOOK = 300 // between two looks at the CLI's file while it works; a look that finds nothing new is one stat
const GONE = 'CLI 的終端結束了，這一回合沒有做完。'
const FRESH = '新的對話從這裡開始；CLI 不記得上面說過的內容。'
const RAN = '指令已送進終端。CLI 不回報指令的結果，請到終端分頁看。'
const isRunCommand = b => b.status === 'answered' && !b.promptId && /^\s*\//u.test(b.body)
const working = seat => seat.state === 'busy' || seat.state === 'permission'
const keyOf = (seat,id,kind) => JSON.stringify([seat,id,kind])
const clientId = (row,id) => row.origin?.kind === 'session' && row.origin.sessionId === id
  ? row.origin.clientMessageId : row.origin?.kind === 'room' ? row.dedupeKey : null

// The page words the kind itself, from `seatStop`; this is what a reader without it shows.
const FAILED = {usage:'額度用完了，這一回合停在這裡。',timeout:'等模型回應太久，逾時了，這一回合沒有做完。',
  error:'這一回合出錯了，沒有做完。',other:'這一回合沒有做完。'}
const failureWords = ({kind,reason}) => FAILED[kind]+(reason ? 'CLI 說：'+reason : 'CLI 沒說原因。')

// `chatOf(id)`: optional. For a conversation whose CLI the host may start again when the person speaks
// to it, { live(), reopen({ inPlace }) }; null for any other, whose reads and writes need a seat.
// `permissionOf(id)`: what the person picked, { mode, change(mode) }, or { mode, why } where it cannot be
// changed; null when nobody knows.
export function createSessions({db,driver,seatOf,sessionOf,describeSession,chatOf = () => null,permissionOf = () => null,attachments = null,clock = Date.now,ids = randomUUID}) {
  const store = openJournal(db), steps = createSteps(store), prompts = createPrompts({store,driver,keyOf})
  // Unique positive JSON-safe number, independent of the wall clock and journal cursor.
  const nextFence = () => 1 + createHash('sha256').update(String(ids())).digest().readUIntBE(0,6)
  const host = String(ids()), listeners = new Set()
  const said = createSaid({store,steps,clock,message,endTurn:(...a) => endTurn(...a)})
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
          store.set(s,key('fresh'),{kind:'status',text:FRESH},at)
        break
      case 'outbox_submit': case 'owner_turn': {
        // An intervening submit is not a receipt for the previous turn.
        endTurn(s,'unverifiable',at); s.parent = null; takesAgain(s,at)
        const row = e.disposition === 'outbox_submit' && boxes.find(b => b.sessionId === e.sessionId && b.promptId === e.promptId)
        const cid = row && clientId(row,s.id), text = typed(p.prompt)
        const user = cid ? itemKey.agentJournalSubmissionKey(cid) : key('user')
        const hasText = typeof text === 'string' && !text.startsWith('<task-notification>')
        s.turn = key('turn'); s.pid = e.promptId
        if (e.promptId) store.q('INSERT OR IGNORE INTO native_turn VALUES(?,?,?,?)').run(s.seat,e.sessionId,e.promptId,s.turn)
        if (hasText) store.set(s,user,spoken(text),at,s.turn)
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
        if (!e.promptId || e.promptId === s.pid) {
          const {kind,reason,resetsAt} = failureOf(p,said.failed(s,e)), about = {kind,...(reason ? {reason} : {}),...(resetsAt ? {resetsAt} : {})}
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
      if (!key || store.entry(s,key)) continue
      store.set(s,key,message('user',b.body),b.updatedAt)
      if (!/^\s*\/clear\b/u.test(b.body)) store.set(s,JSON.stringify([key,'ran']),{kind:'status',text:RAN},b.updatedAt)
    }
  }
  function receipts(s,boxes) {
    commands(s,boxes)
    for (const b of boxes) {
      const id = clientId(b,s.id)
      if (typeof id !== 'string' || !id) continue
      const old = store.receipt(s,id)
      // What the CLI reported as submitted has arrived, however its turn ended.
      const state = b.status === 'cancelled' || (b.status === 'failed' && !b.promptId) ? 'rejected' : b.status === 'failed' ? 'accepted' : b.status === 'unknown' ? 'unknown'
        : Number.isSafeInteger(b.turn) || isRunCommand(b) ? 'accepted' : 'pending'
      const mine = b.origin.kind === 'session' && b.origin.sessionId === s.id
      const same = old?.dispatchState === state
      const receipt = {clientMessageId:id,fence:old?.fence ?? (mine ? b.origin.fence : null) ?? s.fence,
        payloadFingerprint:old?.payloadFingerprint ?? (mine ? b.origin.payloadFingerprint : null) ?? bodyHash(s.id,message('user',b.body)),dispatchState:state,
        providerItemId:state === 'accepted' && (b.promptId || isRunCommand(b)) ? itemKey.agentJournalSubmissionKey(id) : null,
        reason:state === 'rejected' || state === 'unknown' ? b.reason ?? b.status : null,
        // The page words this kind itself: it was not delivered, send it again. A bare reason it shows as is.
        ...(state === 'rejected' && mine ? {rejection:{kind:'notDelivered'}} : {}),
        handoverRecorded:true,...(b.sendAt != null ? {handedOverAt:b.sendAt} : {}),
        submittedAt:b.queuedAt,resolvedAt:state === 'pending' ? null : same ? old.resolvedAt : b.updatedAt,
        submittedSequence:old?.submittedSequence ?? s.head+1}
      store.putReceipt(s,receipt)
      writes.admitted(s,b,receipt)
    }
  }
  // What was queued for a seat the conversation has since left is settled by that seat's own outbox.
  function late(s,seat) {
    const seats = store.q(`SELECT DISTINCT o.seat FROM operations o JOIN receipts r ON r.sid=o.sid AND r.key=o.op
      WHERE o.sid=? AND o.seat<>? AND json_extract(r.value,'$.dispatchState')='pending'`).all(s.id,seat)
    for (const old of seats) receipts(s,driver.outbox(old.seat))
  }
  // The conversation as it can be read now. One whose CLI is gone, and can be started again, is at rest.
  function readable(id) {
    if (seatFor(id)) return store.get(id)
    if (!chatOf(id) || !store.get(id)) return null
    return store.tx(() => {
      const s = store.get(id), at = clock(), {head} = s
      lost(s,at,GONE); helpersChanged(s,settleHelpers(s.helpers ??= {},at))
      prompts.settle(s,at,true); prompts.stuck(s,null,[],at); endTurn(s,'unverifiable',at)
      if (s.blocked) { store.remove(s,s.blocked); s.blocked = null }
      if (s.working) { s.working = false; store.change(s,'frame','',null) }
      late(s,'')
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
  function reconcile(id,seat) {
    return store.tx(() => {
      const pos = store.offset(seat.id)
      if (pos && pos.sid !== id) throw Error('Seat already belongs to another conversation')
      const s = store.get(id) ?? {id,epoch:String(ids()),head:0,seat:null,turn:null,pid:null,blocked:null}
      const initial = s.head
      if (s.host !== host || s.seat !== seat.id) {
        if (s.seat !== seat.id) {
          if (s.seat) drain(s,s.seat,driver.outbox(s.seat),true) // nobody comes back to what still waited there
          helpersChanged(s,settleHelpers(s.helpers ??= {},clock()))
          steps.closeAll(s,clock())
          prompts.settle(s,clock(),true); prompts.stuck(s,null,[],clock()); endTurn(s,'unverifiable',clock()); s.parent = null
          if (s.blocked) { store.remove(s,s.blocked); s.blocked = null }
        }
        s.host = host; s.seat = seat.id; s.fence = nextFence(); store.change(s,'frame','',null)
      }
      // A conversation written down before this was kept: what its seat has already told is read once more.
      s.runs ??= runsSince((after,n) => driver.eventsAfter(seat.id,after,n),{},pos?.last ?? 0).runs
      const boxes = driver.outbox(seat.id), held = drain(s,seat.id,boxes,gone(seat))
      if (gone(seat)) { lost(s,seat.updatedAt,GONE); helpersChanged(s,settleHelpers(s.helpers ??= {},seat.updatedAt)); steps.closeAll(s,seat.updatedAt); endTurn(s,'unverifiable',seat.updatedAt) }
      if (s.stop && (s.stop.seat !== seat.id || seat.fault !== 'stop_failure' && !gone(seat))) takesAgain(s,clock())
      commands(s,boxes) // before the card that says what one of them opened
      prompts.settle(s,seat.updatedAt,gone(seat)); prompts.stuck(s,gone(seat) ? null : seat,boxes,seat.updatedAt)
      const elsewhere = !gone(seat) && prompts.elsewhere(seat)
      if (elsewhere && !s.blocked) {
        s.blocked = keyOf(seat.id,s.head+1,'block')
        store.set(s,s.blocked,{kind:'status',text:'這位成員的 CLI 在終端裡等你回答'},seat.stateSince ?? seat.updatedAt,s.turn)
      } else if (!elsewhere && s.blocked) { store.remove(s,s.blocked); s.blocked = null }
      receipts(s,boxes); late(s,seat.id)
      const busy = working(seat) || held // what ended the turn is known, but not yet written here
      if (s.working !== busy) { s.working = busy; store.change(s,'frame','',null) }
      store.save(s)
      return {s,held}
    })
  }
  // The file grows between two events, and nothing tells of it. Looked at only while a CLI works, or while
  // an event waits for it.
  function lookAgain(watched) {
    clearTimeout(timer); timer = null
    if (closed || !watched.length) return
    timer = setTimeout(() => {
      timer = null
      if (closed) return
      try { if (watched.some(({s,held}) => held || said.waiting(s))) sync(); else lookAgain(watched) }
      catch (err) { console.error('murcott chat: ' + String(err?.message ?? err)); lookAgain(watched) }
    },LOOK)
    timer.unref?.()
  }
  function sync() {
    available()
    const watched = []
    for (const seat of driver.seats()) {
      const id = sessionOf(seat.id)
      if (typeof id !== 'string' || seatOf(id) !== seat.id) continue
      const now = reconcile(id,seat)
      if (now.held || now.s.file && (now.s.working || said.waiting(now.s))) watched.push(now)
    }
    lookAgain(watched)
    for (const fn of [...listeners]) {
      try { fn() } catch { listeners.delete(fn) }
    }
  }
  // Another permission mode took another CLI. Said once for each seat, or the change would show nowhere.
  function renewed({sessionId,seatId,mode}) {
    sync()
    store.tx(() => {
      const s = store.get(sessionId)
      if (s?.seat !== seatId) return
      const goesOn = store.rows(s).some(r => r.body.kind === 'turn')
      store.set(s,keyOf(seatId,0,'mode'),{kind:'status',text:'許可模式改成 '+modeName(mode)+'，Claude Code 已用新模式'+(goesOn ? '接續' : '')+'重開。'},clock())
      store.save(s)
    })
    sync()
  }
  const writes = createWrites({store,seatFor,chatOf,driver,sync,gone,attachments})
  const answers = createAnswers({store,seatFor,chatOf,driver,sync,gone,permissionOf,clock})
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
      runs:saidRuns(store.get(sessionId)?.runs,describeSession?.(sessionId)?.launch) ?? {},
      // Picked while the CLI was at work: it still runs in the old mode, and is started again when its turn ends.
      ...(picked?.waits && mode ? {runningPermissionMode:mode,permissionModeWaits:true} : {}),
      // Nothing picked means the person's own settings decide; then what the CLI reports is what it says.
      ...(picked ? {permissionMode:picked.mode ?? 'own',...(mode ? {reportedPermissionMode:mode} : {})} : {})}}
  }
  // The page asks who holds a chat before it wakes anything in that workspace. The host does, also
  // while the CLI is not running; a session it does not know is refused.
  function handoffStatus({sessionId}) {
    available()
    if (!store.get(sessionId)) throw Object.assign(Error('agent_session_identity_required'),{code:'agent_session_identity_required'})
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
  const modelCatalog = () => ({origin:'unknown'})
  return {send:writes.send,refuse:writes.refuse,...answers,options,item,modelCatalog,handoffStatus,renewed,...createReads({store,driver,describeSession,permissionOf,seatFor,readable,sessionOf,sync,listeners,clock}),sync,close}
}
