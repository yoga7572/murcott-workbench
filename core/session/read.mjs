import { isDeepStrictEqual } from 'node:util'
import { coreParams,wire } from './lib/session-lib.generated.mjs'
import { REPLAY } from './store.mjs'
import { pickOf } from '../agent/options.mjs'
import { awaited,awaitedLine } from '../agent/status.mjs'

export const unavailable = () => Object.assign(Error('agent_session_ownership_unknown'),{code:'agent_session_ownership_unknown'})
// What a list says is waiting: the question's own words, or the tool with its command or file.
function waits(permission) {
  const ask = awaited(permission ?? {}), text = ask && awaitedLine(ask.brief)
  if (!ask) return {}
  return ask.asks ? {...(text ? {awaitsBlockingQuestion:{text}} : {}),attentionAsksOnlyQuestions:true}
    : {awaitsApproval:{tool:ask.tool,...(text ? {input:text} : {})}}
}
const cursor = (s,sequence) => ({epoch:s.epoch,sequence})
// The commands the chat's box can send. `/clear` is typed as the person wrote it; for any other the page
// points to the terminal tab. The page has the description in the person's language.
export const COMMANDS = [{name:'clear',kind:'command',builtin:true,description:'Start over. The CLI forgets what was said above.'}]
// What waits for the CLI, published whole with every frame.
const queueOf = s => ({queuedMessages:s.queue?.messages ?? [],queuePause:s.queue?.pause ?? null,nextQueuedMessageId:s.queue?.next ?? null})
const resetFor = (s,c,live) => c.epoch !== s.epoch ? 'epoch_changed' : c.sequence > s.head ? 'cursor_ahead'
  : live && c.sequence < s.head-REPLAY ? 'cursor_compacted' : null

export function createReads({store,driver,describeSession,permissionOf = () => null,seatFor,readable,sessionOf,sync,listeners,clock,startsAgain = () => false}) {
  const q = store.q
  function get(id) {
    const s = readable(id)
    if (!s) throw unavailable()
    return s
  }
  function delta(s,start,limit) {
    const changes = q('SELECT * FROM changes WHERE sid=? AND seq>? ORDER BY seq LIMIT ?').all(s.id,start,limit)
    const items = new Map(), removed = new Set(), submissions = new Map()
    for (const c of changes) {
      if (c.kind === 'item') { items.set(c.key,JSON.parse(c.value)); removed.delete(c.key) }
      if (c.kind === 'remove') { items.delete(c.key); removed.add(c.key) }
      if (c.kind === 'submission') submissions.set(c.key,JSON.parse(c.value))
    }
    return {cursor:cursor(s,changes.at(-1)?.seq ?? start),items:[...items.values()].sort((a,b) => a.sequence-b.sequence),
      removedItemIds:[...removed],submissions:[...submissions.values()]}
  }
  function page(s,{direction,cursor:c,limit = wire.AGENT_SESSION_HISTORY_DEFAULT_LIMIT,fromSequence = 1}) {
    let items, removedItemIds = [], submissions, next, hasOlder, hasNewer
    if (direction === 'after') {
      const d = delta(s,c.sequence,limit)
      ;({items,removedItemIds,submissions} = d)
      next = d.cursor; hasNewer = next.sequence < s.head
      hasOlder = !!q('SELECT 1 FROM entries WHERE sid=? AND pos<=? LIMIT 1').get(s.id,c.sequence)
    } else {
      const end = direction === 'tail' ? s.head+1 : c.sequence
      const all = q('SELECT value FROM entries WHERE sid=? AND pos>=? AND pos<? ORDER BY pos DESC LIMIT ?')
        .all(s.id,fromSequence,end,limit+1)
      hasOlder = all.length > limit
      items = all.slice(0,limit).reverse().map(r => JSON.parse(r.value))
      hasNewer = direction === 'before' && !!q('SELECT 1 FROM entries WHERE sid=? AND pos>=? LIMIT 1').get(s.id,end)
      next = direction === 'tail' ? cursor(s,s.head) : cursor(s,items[0]?.sequence ?? end)
      const low = hasOlder ? items[0].sequence : fromSequence
      const receipts = q(`SELECT value FROM receipts WHERE sid=? AND
        (json_extract(value,'$.submittedSequence') BETWEEN ? AND ? OR
         json_extract(value,'$.providerItemId') IN (SELECT key FROM entries WHERE sid=? AND pos BETWEEN ? AND ?))`)
        .all(s.id,low,end-1,s.id,low,end-1)
      submissions = receipts.map(r => JSON.parse(r.value))
    }
    return {sessionId:s.id,epoch:s.epoch,fence:s.fence,direction,items,removedItemIds,submissions,hasOlder,hasNewer,
      window:{oldest:items.length ? cursor(s,items[0].sequence) : null,newest:items.length ? cursor(s,items.at(-1).sequence) : null,nextCursor:next},
      liveCursor:cursor(s,s.head),working:s.working,...queueOf(s),hostNow:clock()}
  }
  function history(p) {
    sync(); const s = get(p.sessionId)
    if (p.direction !== 'tail') {
      if (!p.cursor) throw Object.assign(Error('Cursor required'),{code:'invalid_argument'})
      const reset = resetFor(s,p.cursor,p.direction === 'after')
      if (reset) return {ok:false,reset,page:page(s,{direction:'tail',limit:p.limit}),fence:s.fence}
    }
    return {ok:true,page:page(s,p)}
  }
  function subscribe({sessionId,cursor:c},emit) {
    sync(); let current = get(sessionId), applied = c, live = true
    const stop = () => { live = false; listeners.delete(publish) }
    function publish(open = false) {
      if (!live) return
      if (!readable(sessionId)) { stop(); emit({type:'end'}); return }
      current = get(sessionId)
      if (!open && applied?.epoch === current.epoch && applied.sequence === current.head) return
      const reset = applied && resetFor(current,applied,true)
      let frame
      if (!applied || reset) {
        const p = page(current,{direction:'tail',limit:wire.AGENT_SESSION_INITIAL_HISTORY_LIMIT})
        applied = p.liveCursor
        frame = {type:reset ? 'reset' : 'snapshot',...(reset ? {reset} : {}),sessionId,page:p,fence:current.fence,commands:COMMANDS,...queueOf(current)}
      } else {
        // A page that has read the history opens here, and the history does not say what it can send.
        const batch = delta(current,applied.sequence,REPLAY)
        applied = batch.cursor
        frame = {type:'batch',sessionId,batch,fence:current.fence,working:current.working,...(open ? {commands:COMMANDS} : {}),...queueOf(current)}
      }
      emit(frame)
    }
    listeners.add(publish)
    try { publish(true) } catch (err) { stop(); throw err }
    return stop
  }
  function statuses() {
    const all = new Map()
    for (const seat of driver.seats()) {
      const id = sessionOf(seat.id)
      if (!id || seatFor(id)?.id !== seat.id) continue
      const info = describeSession?.(id)
      if (!info?.workspaceId || typeof info.workspaceId !== 'string' || !coreParams.StructuredAgent.safeParse(info.agent).success) continue
      // A failed turn leaves the seat held, but asks the person nothing: the next message is taken anyway.
      const s = store.get(id), failed = seat.fault === 'stop_failure', state = failed ? seat.hookState : seat.state
      const status = startsAgain(id) ? 'working' : ['blocked','permission','stuck'].includes(state) ? 'attention' : state === 'busy' || failed && s?.working ? 'working'
        : failed || ['idle','ended'].includes(state) ? 'idle' : null
      const stop = status === 'idle' && !s?.stop?.fault ? s?.stop : null
      const picked = permissionOf(id), runs = picked && seat.permissionMode ? pickOf(seat.permissionMode) : null
      all.set(id,{sessionId:id,workspaceId:info.workspaceId,agent:info.agent,status,latestPrompt:seat.prompt ?? '',
        ...(stop ? stop.kind === 'usage' ? {usageLimitStop:{resetsAt:stop.resetsAt ?? null}} : {turnOutcome:'failure'} : {}),
        updatedAt:seat.updatedAt,...(Number.isSafeInteger(seat.stateSince) ? {statusStartedAt:seat.stateSince} : {}),
        ...(picked ? {permissionMode:picked.mode ?? 'own'} : {}),
        ...(runs ? {...(picked.mode ? {runningPermissionMode:runs} : {}),runtimePermission:{fence:s?.fence ?? 0,mode:runs}} : {}),
        ...(seat.model ? {reportedModel:seat.model} : {}),...(seat.lastMessage ? {lastAssistantMessage:seat.lastMessage} : {}),
        ...(seat.state === 'permission' ? waits(seat.permission) : {})})
    }
    return all
  }
  function subscribeStatus(_p,emit) {
    sync(); let previous = statuses(), live = true
    function publish() {
      const now = statuses(), old = previous
      previous = now
      const removed = [...old.keys()].filter(id => !now.has(id))
      if (removed.length && live) emit({type:'removed',sessionIds:removed})
      for (const [id,session] of now) if (live && !isDeepStrictEqual(old.get(id),session)) emit({type:'status',session})
    }
    function stop() { live = false; listeners.delete(publish) }
    listeners.add(publish)
    try { emit({type:'snapshot',sessions:[...previous.values()]}) } catch (err) { stop(); throw err }
    return stop
  }
  return {history,subscribe,subscribeStatus}
}
