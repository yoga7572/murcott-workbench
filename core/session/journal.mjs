import { createHash, randomUUID } from 'node:crypto'
import { typed } from '../seat/driver.mjs'
import { itemKey, mutation } from './lib/session-lib.generated.mjs'
import { createWrites } from './write.mjs'
import { createReads,unavailable } from './read.mjs'
import { openJournal } from './store.mjs'

export const message = (role,text) => ({kind:'message',role,blocks:[{type:'text',text}]})
export const bodyHash = (sessionId,body) => mutation.structuredAgentSessionPayloadFingerprint({
  method:'agentSession.send', sessionId, fields:{body}
})
export const gone = seat => seat.state === 'ended' || seat.hookState === 'ended' || seat.fault === 'terminal_gone'
const working = seat => seat.state === 'busy' || seat.state === 'permission'
const resolution = (state,at) => ({state,resolvedBy:null,selectedOptionId:null,resolvedAt:at})
const keyOf = (seat,id,kind) => JSON.stringify([seat,id,kind])
const clientId = (row,id) => row.origin?.kind === 'session' && row.origin.sessionId === id
  ? row.origin.clientMessageId : row.origin?.kind === 'room' ? row.dedupeKey : null

export function createSessions({db,driver,seatOf,sessionOf,describeSession,clock = Date.now,ids = randomUUID}) {
  const store = openJournal(db)
  // Unique positive JSON-safe number, independent of the wall clock and journal cursor.
  const nextFence = () => 1 + createHash('sha256').update(String(ids())).digest().readUIntBE(0,6)
  const host = String(ids()), listeners = new Set()
  let closed = false
  function available() { if (closed) throw Error('Session journal closed') }
  function seatFor(id) {
    const key = seatOf(id)
    if (typeof key !== 'string' || sessionOf(key) !== id) return null
    return driver.seats().find(s => s.id === key) ?? null
  }
  function approvalEnd(s,at,cancelled = false) {
    if (!s.approval) return
    const old = store.entry(s,s.approval)
    store.set(s,s.approval,{...old.body,description:cancelled ? '終端已不再等待；結果未知。' : '終端已不再等待；未觀測到選項或回答者。',
      resolution:resolution(cancelled ? 'cancelled' : 'resolved',at)},at)
    s.approval = null
  }
  function endTurn(s,state,at) {
    if (!s.turn) return
    const row = store.entry(s,s.turn)
    store.set(s,s.turn,{...row.body,state,...(state === 'unverifiable' ? {} : {completedAt:at})},at)
    s.turn = s.pid = null
  }
  function reduce(s,e,boxes) {
    const at = e.at, p = e.payload, key = k => keyOf(s.seat,e.id,k)
    switch (e.disposition) {
      case 'session_start': case 'session_end':
        approvalEnd(s,at,true); endTurn(s,'unverifiable',at); s.parent = null
        if (e.disposition === 'session_start') { s.fence = nextFence(); store.change(s,'frame','',null) }
        break
      case 'outbox_submit': case 'owner_turn': {
        // An intervening submit is not a receipt for the previous turn.
        endTurn(s,'unverifiable',at); approvalEnd(s,at); s.parent = null
        const row = e.disposition === 'outbox_submit' && boxes.find(b => b.sessionId === e.sessionId && b.promptId === e.promptId)
        const cid = row && clientId(row,s.id), text = typed(p.prompt)
        const user = cid ? itemKey.agentJournalSubmissionKey(cid) : key('user')
        const hasText = typeof text === 'string' && !text.startsWith('<task-notification>')
        s.turn = key('turn'); s.pid = e.promptId
        if (e.promptId) store.q('INSERT OR IGNORE INTO native_turn VALUES(?,?,?,?)').run(s.seat,e.sessionId,e.promptId,s.turn)
        if (hasText) store.set(s,user,message('user',text),at,s.turn)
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
        if (typeof p.last_assistant_message === 'string' && p.last_assistant_message.length)
          store.set(s,key('reply'),message('assistant',p.last_assistant_message),at,follow ? s.parent : same ? s.turn : prior || null)
        if (same) {
          s.parent = e.disposition === 'outbox_stop' ? s.turn : null
          approvalEnd(s,at); endTurn(s,'completed',at)
        } else if (follow) approvalEnd(s,at)
        break
      }
      case 'permission': {
        if (e.name !== 'PermissionRequest') break
        approvalEnd(s,at)
        const detail = JSON.stringify(p.tool_input), tool = typeof p.tool_name === 'string' && p.tool_name
        const chars = detail && Array.from(detail)
        s.approval = key('approval')
        store.set(s,s.approval,{kind:'approval',title:tool || '許可請求',...(tool ? {toolName:tool} : {}),
          detail:chars?.length > 4096 ? chars.slice(0,4095).join('')+'…' : detail ?? null,
          description:'請在這位成員的終端分頁回答。',options:[],resolution:resolution('pending',null)},at,s.turn ?? s.parent)
        break
      }
      case 'stop_failure':
        if (!e.promptId || e.promptId === s.pid) { approvalEnd(s,at,true); endTurn(s,'interrupted',at) }
        break
    }
  }
  function receipts(s,boxes) {
    for (const b of boxes) {
      const id = clientId(b,s.id)
      if (typeof id !== 'string' || !id) continue
      const old = store.receipt(s,id)
      const state = ['cancelled','failed'].includes(b.status) ? 'rejected' : b.status === 'unknown' ? 'unknown'
        : Number.isSafeInteger(b.turn) ? 'accepted' : 'pending'
      const mine = b.origin.kind === 'session' && b.origin.sessionId === s.id
      const same = old?.dispatchState === state
      const receipt = {clientMessageId:id,fence:old?.fence ?? (mine ? b.origin.fence : null) ?? s.fence,
        payloadFingerprint:old?.payloadFingerprint ?? (mine ? b.origin.payloadFingerprint : null) ?? bodyHash(s.id,message('user',b.body)),dispatchState:state,
        providerItemId:state === 'accepted' && b.promptId ? itemKey.agentJournalSubmissionKey(id) : null,
        reason:state === 'rejected' || state === 'unknown' ? b.reason ?? b.status : null,
        handoverRecorded:true,...(b.sendAt != null ? {handedOverAt:b.sendAt} : {}),
        submittedAt:b.queuedAt,resolvedAt:state === 'pending' ? null : same ? old.resolvedAt : b.updatedAt,
        submittedSequence:old?.submittedSequence ?? s.head+1}
      store.putReceipt(s,receipt)
      writes.admitted(s,b,receipt)
    }
  }
  function reconcile(id,seat) {
    return store.tx(() => {
      const pos = store.offset(seat.id)
      if (pos && pos.sid !== id) throw Error('Seat already belongs to another conversation')
      const s = store.get(id) ?? {id,epoch:String(ids()),head:0,seat:null,turn:null,pid:null,approval:null,blocked:null}
      const initial = s.head
      if (s.host !== host || s.seat !== seat.id) {
        if (s.seat !== seat.id) {
          approvalEnd(s,clock(),true); endTurn(s,'unverifiable',clock()); s.parent = null
          if (s.blocked) { store.remove(s,s.blocked); s.blocked = null }
        }
        s.host = host; s.seat = seat.id; s.fence = nextFence(); store.change(s,'frame','',null)
      }
      const boxes = driver.outbox(seat.id)
      let last = pos?.last ?? 0
      for (;;) {
        const events = driver.eventsAfter(seat.id,last,256)
        for (const e of events) { reduce(s,e,boxes); last = e.id }
        if (events.length < 256) break
      }
      store.advance(seat.id,id,last)
      if (gone(seat)) { approvalEnd(s,seat.updatedAt,true); endTurn(s,'unverifiable',seat.updatedAt) }
      else if (seat.hookState !== 'permission') approvalEnd(s,seat.updatedAt)
      if (seat.state === 'blocked' && !s.blocked) {
        s.blocked = keyOf(seat.id,s.head+1,'block')
        store.set(s,s.blocked,{kind:'status',text:'這位成員的 CLI 在終端裡等你回答'},seat.stateSince ?? seat.updatedAt,s.turn)
      } else if (seat.state !== 'blocked' && s.blocked) { store.remove(s,s.blocked); s.blocked = null }
      receipts(s,boxes)
      if (s.working !== working(seat)) { s.working = working(seat); store.change(s,'frame','',null) }
      store.save(s)
      return {id,seat,s,initial}
    })
  }
  function sync() {
    available()
    for (const seat of driver.seats()) {
      const id = sessionOf(seat.id)
      if (typeof id !== 'string' || seatOf(id) !== seat.id) continue
      reconcile(id,seat)
    }
    for (const fn of [...listeners]) {
      try { fn() } catch { listeners.delete(fn) }
    }
  }
  const writes = createWrites({store,seatFor,driver,sync,gone})
  const off = driver.subscribe(sync)
  function close() {
    if (closed) return
    closed = true; off(); listeners.clear(); store.close()
  }
  function options({sessionId}) {
    available(); const seat = seatFor(sessionId)
    if (!seat) throw unavailable()
    return {models:[],modelsKnown:false,acceptsImages:false,current:{acceptedInputSources:{},...(seat.model ? {reportedModel:seat.model} : {})}}
  }
  const modelCatalog = () => ({origin:'unknown'})
  return {send:writes.send,refuse:writes.refuse,options,modelCatalog,...createReads({store,driver,describeSession,seatFor,sessionOf,sync,listeners,clock}),sync,close}
}
