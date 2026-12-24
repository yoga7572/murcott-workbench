// What the person said to a CLI that was not ready for it. It waits in the seat's outbox on this host,
// and not in the terminal, so until its turn comes it can still be changed or deleted. After a turn that
// did not end well nothing of it follows by itself: the queue is paused, and going on is the person's press.
import { isDeepStrictEqual } from 'node:util'
import { no,terminalOnly,unsupported } from './write.mjs'

export const WITHDRAWN = 'withdrawn'
const LEASE = 120_000 // the page renews it four times in this while somebody edits
export const isCard = (s,b) => b.origin?.kind === 'session' && b.origin.sessionId === s.id && b.origin.held === true
// What a card says of itself. One that is being typed is still a card: until the terminal has taken it the
// chat holds no message of it, and it can no longer be changed.
export const WAITS = {queued:'waiting',sending:'sending'}
// How long a CLI that was started again is said to be on its way. One that is up reports it well before
// that; one that has not may stand at a question in its terminal that nothing here can see.
const START = 30_000
const FAILED = new Set(['error','usage','timeout'])
// Why the cards wait. How the last turn ended is what turnEnd made of its event and of the CLI's own line
// about it, which the journal keeps in `s.ended`. That they wait at all is the seat's own record.
const pauseOf = (s,seat) => FAILED.has(seat.pause) ? s.ended ?? seat.pause : seat.pause

export function createQueue({store,seatFor,chatOf,driver,sync,spoken,bodyHash,attachments,once,awake,gone,clock}) {
  // Conversations whose CLI is being started again because the person pressed "Resume": {reason, seat,
  // since, late}: why the cards had waited, and, once the press is through, the seat that types them, since
  // when, and whether that has gone on for longer than START. Gone with this host.
  const starting = new Map()
  // 'restarting': the CLI is on its way, until the first card is typed or something else has come up that
  // the chat tells of: the seat stopped, its CLI is at work or asks for something in the terminal, somebody
  // is changing the first card. 'silent': it should have been up by now and has reported nothing.
  function startOf(s,seat,boxes) {
    const now = starting.get(s.id)
    if (!now?.seat) return now ? 'restarting' : null
    const first = boxes.find(b => isCard(s,b) && b.status === 'queued')
    // While a card is typed, and until it is reported, the seat's hooks are 'pending'; then 'busy'.
    if (seat?.id !== now.seat || !first || seat.pause || seat.fault || gone(seat) || seat.state === 'blocked' ||
        !['unknown','idle'].includes(seat.hookState) || seat.state === 'idle' && driver.holds(first.id)) {
      starting.delete(s.id); return null
    }
    now.late ||= clock() - now.since >= START
    return !now.late ? 'restarting' : seat.hookState === 'unknown' ? 'silent' : null
  }
  // Nothing tells that START has gone by, so the journal asks: is it waited for, and is it over?
  const starts = id => Boolean(starting.get(id)?.seat) && !starting.get(id).late
  // From the press on, before there is a terminal too, until startOf says otherwise.
  const again = id => starting.has(id) && !starting.get(id).late
  const overdue = id => starts(id) && clock() - starting.get(id).since >= START
  // Only of a conversation that "Resume" can start a CLI for, since the page says that it does.
  function cliGone(s,seat) {
    const chat = chatOf(s.id)
    return Boolean(chat) && (gone(seat) || !chat.live() || driver.cliLeft(seat.id))
  }
  function publish(s,seat,boxes) {
    const shown = boxes.filter(b => WAITS[b.status] && isCard(s,b)), cards = shown.filter(b => b.status === 'queued')
    const reason = seat && cards.length ? pauseOf(s,seat) : null, start = startOf(s,seat,boxes)
    const pause = start === 'restarting' && cards.length ? {reason:starting.get(s.id).reason,restarting:true}
      : reason ? {reason,...(cliGone(s,seat) ? {cliGone:true} : {})} : null
    const now = {messages:shown.map((b,position) => ({messageId:b.origin.clientMessageId,position,body:spoken(b.body),state:WAITS[b.status]})),
      pause,next:seat && cards.length && !reason && !driver.holds(cards[0].id) ? cards[0].origin.clientMessageId : null}
    if (isDeepStrictEqual(s.queue ?? {messages:[],pause:null,next:null},now)) return
    s.queue = now; store.change(s,'frame','',null)
  }
  // The cards stand at the conversation's seat, also while its CLI is gone.
  const find = (s,id) => s.seat && driver.outbox(s.seat).find(b => isCard(s,b) && b.origin.clientMessageId === id)
  // Why a card is no longer there: it was typed, or it was taken back.
  const went = (row,messageId) => ({messageId,disposition:!row ? 'missing' : row.status === 'cancelled' ? 'withdrawn' : 'dispatched'})

  function queuedMessageDelete(p) {
    return once(p,'agentSession.queuedMessageDelete',s => {
      const row = find(s,p.messageId)
      return row?.status === 'queued' && driver.cancel(row.id,WITHDRAWN) ? {deleted:true,messageId:p.messageId}
        : {deleted:false,...went(row,p.messageId)}
    },{absent:true})
  }
  function queuedMessageUpdate(p) {
    if (p.images || p.skills) return unsupported('排隊中的訊息只能改文字。')
    return once(p,'agentSession.queuedMessageUpdate',s => {
      const {messageId} = p, row = find(s,messageId)
      if (row?.status !== 'queued') return {status:'gone',...went(row,messageId)}
      const old = spoken(row.body), pictures = old.blocks.filter(b => b.type === 'image-ref')
      const text = pictures.length ? attachments.join(pictures.map(b => b.path),p.text) : p.text
      if (terminalOnly(p.text,text)) return terminalOnly(p.text,text)
      if (!text.trim() || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(text))
        return no('agent_session_operation_invalid','無法改成空白或含終端控制字元的訊息。')
      const said = {type:'text',text:p.text}
      // The page puts first words before the pictures and expects the fingerprint of that.
      const body = old.blocks.some(b => b.type === 'text') || !pictures.length ? {...old,blocks:[...pictures,said]} : {...old,blocks:[said,...pictures]}
      const was = bodyHash(s.id,old), fingerprint = bodyHash(s.id,body)
      if (was === fingerprint) return {status:'unchanged',messageId,fingerprint}
      if (was !== p.expectedBodyFingerprint) return {status:'changed',messageId}
      return driver.edit(row.id,text,{...row.origin,payloadFingerprint:fingerprint}) ? {status:'updated',messageId,fingerprint}
        : {status:'gone',messageId,disposition:'dispatched'}
    },{absent:true})
  }
  // The person's "Resume". A seat that has stopped is first made to take messages again, its CLI started
  // once more where it is gone; only then does the first card go. Where that fails nothing is sent.
  function queuedMessagesResume(p) {
    return once(p,'agentSession.queuedMessagesResume',async s => {
      const seat = driver.seat(s.seat)
      if (!seat.pause && !seat.fault && !gone(seat)) return {resumed:false}
      const asOf = driver.causes(seat.id), reason = pauseOf(s,seat) ?? 'ended'
      let resumed = false
      try {
        const refusal = await awake(s.id,{goesOn:true,reopens:() => { starting.set(s.id,{reason}); sync() }})
        if (refusal) return refusal
        const now = seatFor(s.id).id
        resumed = Boolean(now === seat.id ? driver.resume(now,asOf) : driver.resume(now))
        if (resumed && starting.has(s.id)) starting.set(s.id,{reason,seat:now,since:clock()})
      } finally { if (!resumed) starting.delete(s.id) }
      // Not ended, because something else has made the cards wait since the press.
      return resumed ? {resumed} : {resumed,pausedAgain:true}
    },{absent:true})
  }
  // While somebody edits a card, neither it nor what is behind it is typed.
  function queuedMessageEditHold({sessionId,messageId,editId,action,expectedBodyFingerprint}) {
    sync()
    const s = store.get(sessionId), row = s && find(s,messageId)
    if (row?.status !== 'queued') return {status:'gone'}
    const fingerprint = bodyHash(sessionId,spoken(row.body))
    if (action === 'acquire' && fingerprint !== expectedBodyFingerprint) return {status:'changed'}
    if (action === 'renew' && !driver.holds(row.id,editId)) return {status:'expired'}
    driver.hold(row.id,editId,action === 'release' ? 0 : LEASE)
    sync()
    return action === 'release' ? {status:'released'} : {status:'held',fingerprint,leaseDurationMs:LEASE,remainingMs:LEASE}
  }
  return {publish,startOf,starts,again,overdue,actions:{queuedMessageDelete,queuedMessageUpdate,queuedMessagesResume,queuedMessageEditHold}}
}
