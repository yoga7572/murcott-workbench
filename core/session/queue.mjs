// What the person said to a CLI that was not ready for it. It waits in the seat's outbox on this host,
// and not in the terminal, so until its turn comes it can still be changed or deleted. After a turn that
// did not end well nothing of it follows by itself: the queue is paused, and going on is the person's press.
import { isDeepStrictEqual } from 'node:util'
import { no,terminalOnly,unsupported } from './write.mjs'

export const WITHDRAWN = 'withdrawn'
const LEASE = 120_000 // the page renews it four times in this while somebody edits
export const isCard = (s,b) => b.origin?.kind === 'session' && b.origin.sessionId === s.id && b.origin.held === true
const FAILED = new Set(['error','usage','timeout'])
// Why the cards wait. How the last turn ended is what turnEnd made of its event and of the CLI's own line
// about it, which the journal keeps in `s.ended`. That they wait at all is the seat's own record.
const pauseOf = (s,seat) => FAILED.has(seat.pause) ? s.ended ?? seat.pause : seat.pause

export function createQueue({store,seatFor,driver,sync,spoken,bodyHash,attachments,once,awake,gone}) {
  function publish(s,seat,boxes) {
    const cards = boxes.filter(b => b.status === 'queued' && isCard(s,b))
    const reason = seat && cards.length ? pauseOf(s,seat) : null
    const now = {messages:cards.map((b,position) => ({messageId:b.origin.clientMessageId,position,body:spoken(b.body),state:'waiting'})),
      pause:reason ? {reason} : null,next:seat && cards.length && !reason && !driver.holds(cards[0].id) ? cards[0].origin.clientMessageId : null}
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
      const asOf = driver.causes(seat.id), refusal = await awake(s.id,{goesOn:true})
      if (refusal) return refusal
      const now = seatFor(s.id).id
      return {resumed:Boolean(now === seat.id ? driver.resume(now,asOf) : driver.resume(now))}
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
  return {publish,actions:{queuedMessageDelete,queuedMessageUpdate,queuedMessagesResume,queuedMessageEditHold}}
}
