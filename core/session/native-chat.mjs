// A terminal tab read as a chat: the page asks for the conversation its CLI is in, and gets what the CLI
// wrote in its own file. Claude comes from a seat this host started; Codex comes from its
// authorized local history. The path the page sends along is not used. Nothing is written here.
import { RpcError } from '../rpc/host.mjs'
import { decodeLifecycle,decodeLine,plainImage } from './lib/transcript-lib.generated.mjs'
import { codexPage,codexAppend,codexStat,codexWarning,terminalLifecycle,PAGE_BYTES } from './codex-chat.mjs'
import { helperBlocks,helperEvent,settleHelpers } from './helpers.mjs'
import { isTranscript,linesBack,linesFrom,readLine,sizeOf,unreadWords } from './transcript.mjs'

const DEFAULT = 40, MOST = 2000, LOOK = 300
const refuse = words => { throw new RpcError('invalid_argument',words) }
const token = v => typeof v === 'string' && v.length > 0 && v.length <= 1024
const over = seat => seat.state === 'ended' || seat.hookState === 'ended' || seat.fault === 'terminal_gone'

export function createNativeChat({driver,attachments = null,every = LOOK,codex,codexPageBytes = PAGE_BYTES}) {
  const receipts = new Map(), open = new Set(), named = new Map()
  let closed = false

  function parameters(p) {
    if (p === null || typeof p !== 'object' || !token(p.agent) || !token(p.sessionId) ||
        p.limit !== undefined && !(Number.isSafeInteger(p.limit) && p.limit > 0) ||
        p.beforeOffset !== undefined && !(Number.isSafeInteger(p.beforeOffset) && p.beforeOffset >= 0)) refuse('Invalid session parameters')
  }
  function check(p) {
    parameters(p)
    if (p.agent !== 'claude') refuse(`This host cannot read the conversations of ${p.agent.slice(0,40)}.`)
    const seat = driver.seats().findLast(s => s.sessionId === p.sessionId)
    if (!seat) refuse('No tab of this window runs that conversation, so its file is not read.')
    if (!isTranscript(seat.transcriptPath,seat.sessionId)) refuse('The CLI of this tab has not said where it writes its conversation. It can be read in the terminal.')
    return {id:seat.id,cli:seat.sessionId,path:seat.transcriptPath,limit:Math.min(p.limit ?? DEFAULT,MOST)}
  }

  // The accepted start of this session, not a typed command, tells us about a clear.
  // As in the journal, a boundary separates prior turns. SessionEnd can arrive late.
  function factsOf({id,cli,path}) {
    let h = receipts.get(id)
    if (h?.cli !== cli) receipts.set(id,h = {cli,last:0,all:{},spoken:false})
    for (;;) {
      const events = driver.eventsAfter(id,h.last,256)
      for (const e of events) {
        h.last = e.id
        if (e.disposition === 'owner_turn' || e.disposition === 'outbox_submit') h.spoken = true
        if (e.disposition === 'session_start' && e.name === 'SessionStart') {
          const {source,transcript_path} = e.payload
          h.clear = h.spoken && e.sessionId === cli && source === 'clear'
            ? {id:e.id,at:e.at,path:transcript_path} : null
          if (source === 'clear' || source === 'startup') h.spoken = false
        }
        if (e.sessionId === cli) helperEvent(h.all,e,path)
      }
      if (events.length < 256) break
    }
    const seat = driver.seats().find(s => s.id === id)
    if (seat && over(seat)) settleHelpers(h.all,seat.updatedAt)
    return {helpers:Object.values(h.all),clear:h.clear?.path === path ? h.clear : null}
  }
  const helperRow = (h,order) => ({id:'subagent:'+h.id,role:'system',blocks:helperBlocks(h,'terminal'),timestamp:h.startedAt,source:'transcript',transcriptOrder:order})

  // One reader: what it has seen of the file so far, in a page or in a stream.
  function reader(source) {
    const calls = new Map(), placed = new Map(), seen = {bad:0,version:undefined,at:null,talk:0}
    function message(line) {
      const {record,quiet,bad,version} = readLine(line)
      if (bad) { seen.bad++; seen.version ??= version; seen.at = Math.max(seen.at ?? 0,line.at); return null }
      if (record.isSidechain === true) return null
      if (!quiet) {
        seen.talk++
        for (const c of Array.isArray(record.message.content) ? record.message.content : [])
          if (c.type === 'tool_use' && typeof c.id === 'string') calls.set(c.id,line.at)
      }
      const m = decodeLine(line.text,'line-'+line.at)
      if (!m) return null
      return {...m,transcriptOrder:line.at,blocks:m.blocks.flatMap(b => {
        if (b.type === 'image-ref') return [plainImage(b)]
        const split = m.role === 'user' && b.type === 'text' ? attachments?.split(b.text) : null
        return split?.images.length ? [...split.images.map(path => plainImage({type:'image-ref',path})),...(split.rest ? [{...b,text:split.rest}] : [])] : [b]
      })}
    }
    // Rows that are not lines: each helper beside the call that started it, and what could not be read.
    function extras(end,{page = false,facts = factsOf(source)} = {}) {
      const rows = []
      for (const h of facts.helpers) {
        // An older page holds only the helpers it has the call of.
        if (!placed.has(h.id)) { if (calls.has(h.call)) placed.set(h.id,calls.get(h.call)+1); else if (!page && h.state === 'working') placed.set(h.id,end+1); else continue }
        rows.push(helperRow(h,placed.get(h.id)))
      }
      if (seen.bad) rows.push({id:'murcott-unread',role:'system',blocks:[{type:'text',text:unreadWords(seen.bad,seen.version),tone:'warning'}],
        timestamp:null,source:'transcript',transcriptOrder:seen.at+1})
      return rows
    }
    function tail(before,older = false) {
      const messages = []
      let hasMore = false, lifecycle
      const end = linesBack(source.path,before,line => {
        if (messages.length === source.limit) {
          // One more look, for the answer whether there is more.
          const {record,bad} = readLine(line)
          if (bad || !decodeLine(line.text,'x') || record.isSidechain === true) return true
          hasMore = true
          return false
        }
        const m = message(line)
        lifecycle ??= line.long ? undefined : decodeLifecycle(line.text,'line-'+line.at) ?? undefined
        if (m) messages.push(m)
      })
      messages.reverse()
      const beforeOffset = messages[0]?.transcriptOrder ?? 0
      const facts = factsOf(source), {clear} = facts
      const all = [...messages,...extras(end,{page:older,facts})].sort((a,b) => a.transcriptOrder-b.transcriptOrder)
      if (clear && !hasMore && (!older || messages.length > 0)) {
        // A display row before byte zero, never a file cursor. Keep it with the first
        // record when the renderer trims a window of exactly 300 transcript lines.
        const row = {id:'murcott-clear:'+clear.id,role:'system',
          blocks:[{type:'text',text:'上下文已清除',presentation:'context-cleared'}],
          timestamp:clear.at,source:'transcript',transcriptOrder:-1,transcriptOffset:beforeOffset}
        if (messages.length && all[0] === messages[0]) messages[0].transcriptOffset = beforeOffset
        all.unshift(row)
      }
      return {end,page:{messages:all,hasMore,beforeOffset,...(lifecycle ? {lifecycle} : {}),
        ...(!messages.length && seen.bad && !seen.talk ? {error:unreadWords(seen.bad,seen.version)} : {})}}
    }
    return {message,extras,tail}
  }

  const inaccessible = 'This Codex conversation is not available to read.'
  const changed = 'This Codex conversation is no longer available to read.'
  async function locate(p) {
    const source = await codex(p.sessionId)
    if (source?.refused === 'packed') refuse('Compressed Codex conversations cannot be read as chat.')
    if (source?.refused === 'legacy') refuse('Legacy Codex conversations cannot be read as chat.')
    if (!source || !source.still() || closed) refuse(inaccessible)
    return source
  }
  async function readCodex(p) {
    const source = await locate(p)
    try {
      const {page} = codexPage(source,Math.min(p.limit ?? DEFAULT,MOST),p.beforeOffset,codexPageBytes)
      return page.error ? {error:page.error} : page
    }
    catch { refuse(changed) }
  }

  function readSession(p) {
    parameters(p)
    if (p.agent === 'codex' && codex) return readCodex(p)
    const source = check(p)
    if (!sizeOf(source.path)) return {error:'The CLI has not written this conversation down yet.',notFound:true}
    const {page} = reader(source).tail(p.beforeOffset,p.beforeOffset !== undefined)
    return page.error ? {error:page.error} : page
  }

  async function subscribeCodex(p,emit,signal) {
    let live = !closed && !signal?.aborted, timer, source, file, next = 0, bad = 0, latest, draining = false
    const stop = () => { live = false; clearTimeout(timer); signal?.removeEventListener('abort',stop); open.delete(stop) }
    if (!live) return stop
    open.add(stop); signal?.addEventListener('abort',stop,{once:true})
    const lose = () => {
      if (live) emit({type:'snapshot',messages:[],hasMore:false,error:changed})
      stop()
    }
    function first(type) {
      file = codexStat(source)
      if (!file) throw Error('Conversation changed')
      const {end,page} = codexPage(source,Math.min(p.limit ?? DEFAULT,MOST),undefined,codexPageBytes)
      next = end; bad = 0; latest = undefined; draining = false
      if (live) emit({type,...page})
    }
    async function replace() {
      if (!source.still()) return lose()
      source = await locate(p)
      if (live) first('replacement')
    }
    async function look() {
      if (!source.still()) return lose()
      const now = codexStat(source)
      if (!now || now.dev !== file.dev || now.ino !== file.ino || now.size < file.size ||
          now.size === file.size && (now.mtimeMs !== file.mtimeMs || now.ctimeMs !== file.ctimeMs)) return replace()
      if (now.size === file.size && !draining) return
      let got
      try { got = codexAppend(source,next) } catch { return replace() }
      file = now; draining = got.more
      next = got.next
      if (got.latest) latest = got.latest
      if (got.bad) { bad += got.bad; got.messages.push(codexWarning(bad,got.badAt)) }
      const lifecycle = got.more ? {} : terminalLifecycle(latest)
      if (!got.more) latest = undefined
      if (live && (got.messages.length || lifecycle.lifecycle)) emit({type:'appended',messages:got.messages,...lifecycle})
    }
    function again() {
      timer = setTimeout(async () => {
        if (!live) return
        try { await look() } catch { lose() }
        if (live) again()
      },every)
      timer.unref?.()
    }
    try {
      source = await locate(p)
      if (live) { first('snapshot'); again() }
    } catch (err) { if (live) { stop(); throw err } }
    return stop
  }

  function subscribe(p,emit,signal) {
    parameters(p)
    if (p.agent === 'codex' && codex) return subscribeCodex(p,emit,signal)
    const source = check(p)
    let r = null, next = 0, file = null, rows = new Map(), timer = null, live = true, waited = false
    function first(type) {
      r = reader(source)
      file = sizeOf(source.path)
      if (!file) { r = null; if (!waited) { waited = true; emit({type:'snapshot',messages:[],hasMore:false,pending:true}) } return }
      const {end,page} = r.tail()
      next = end
      rows = new Map(r.extras(end).map(m => [m.id,JSON.stringify(m)]))
      emit({type,...page})
    }
    function look() {
      const now = sizeOf(source.path)
      if (!r) return now && first('snapshot')
      if (!now) return
      if (now.ino !== file.ino || now.size < next) return first('replacement')
      const messages = []
      let lifecycle
      if (now.size !== file.size) {
        file = now
        const got = linesFrom(source.path,next)
        for (const line of got.lines) {
          const m = r.message(line)
          if (m) messages.push(m)
          if (!line.long) lifecycle = decodeLifecycle(line.text,'line-'+line.at) ?? lifecycle
        }
        next = got.next
        if (got.next < got.size && got.lines.length) file = {...file,size:-1} // more than one bite
      }
      for (const m of r.extras(next)) {
        const text = JSON.stringify(m)
        if (rows.get(m.id) !== text) { rows.set(m.id,text); messages.push(m) }
      }
      if (messages.length || lifecycle) emit({type:'appended',messages,...(lifecycle ? {lifecycle} : {})})
    }
    const again = () => { timer = setTimeout(() => { if (!live) return; try { look() } catch (err) { console.error('murcott chat: ' + String(err?.message ?? err)) } if (live) again() },every); timer.unref?.() }
    const stop = () => { live = false; clearTimeout(timer); open.delete(stop) }
    open.add(stop)
    try { first('snapshot'); again() } catch (err) { stop(); throw err }
    return stop
  }

  function register(host) {
    host.method('nativeChat.readSession',readSession)
    host.stream('nativeChat.subscribe',(p,ctx,out) => {
      const name = token(p?.subscriptionId) ? p.subscriptionId : null
      const cleanup = () => { if (name && named.get(name) === ctx.id) named.delete(name) }
      if (p?.agent === 'codex' && codex) {
        // Register before asynchronous lookup so cancellation can abort even while locating the file.
        if (name) named.set(name,ctx.id)
        return Promise.resolve().then(() => subscribe(p,out.result,ctx.signal)).then(stop => () => { stop(); cleanup() },
          err => { cleanup(); throw err })
      }
      const stop = subscribe(p,out.result)
      if (name) named.set(name,ctx.id)
      return () => { stop(); cleanup() }
    })
    host.method('nativeChat.unsubscribe',(p,ctx) => {
      if (!token(p?.subscriptionId)) refuse('Invalid session parameters')
      const id = named.get(p.subscriptionId)
      return {unsubscribed:id !== undefined && ctx.endSubscription(id)}
    })
  }
  return {readSession,subscribe,register,close() { closed = true; for (const stop of [...open]) stop() }}
}
