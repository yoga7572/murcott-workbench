// Puts what the CLI wrote in its own conversation file between the steps its hooks reported: the words
// said in the middle of a turn, and the whole input and output of a step.
//
// Two witnesses tell of one turn, and neither waits for the other. A row keeps the place it first got, so
// whichever is ahead waits for the other, HOLD milliseconds at most. A file that is missing, unreadable or
// silent holds nothing back: then the chat shows what the hooks alone told, as before.
import { errorLine } from './ending.mjs'
import { interrupted, isTranscript, linesFrom, noteOf, readLine, sizeOf, unreadWords } from './transcript.mjs'

export const HOLD = 2000
const START = 16 * 1024 * 1024 // of a file seen for the first time, how much of its end is looked through
const squeeze = text => text.replace(/\s+/g,'')
const STRANGERS = new Set(['unbound','missing_session','inactive_session'])
const STOPS = new Set(['outbox_stop','owner_stop','followup_stop'])

export function createSaid({store,steps,clock,message,endTurn}) {
  const buffers = new Map() // session id -> lines read ahead, of one file

  // The file an event names, if it is the seat's own. Older lines than the event are somebody's past.
  function follow(s,e) {
    const p = e.payload
    if (STRANGERS.has(e.disposition) || p.agent_id || !isTranscript(p.transcript_path,e.sessionId)) return
    if (s.file?.path === p.transcript_path) return
    if (s.file) eat(s,true)
    s.file = {path:p.transcript_path,at:0,since:e.at,pid:null,bad:0}
    buffers.delete(s.id)
  }
  function load(s) {
    const file = s.file && sizeOf(s.file.path)
    if (!file) return null
    // Replaced or cut short: nothing about the old place is true of it.
    if (s.file.ino !== undefined && s.file.ino !== file.ino || file.size < s.file.at)
      Object.assign(s.file,{at:0,pid:null,since:s.file.last ?? s.file.since}), buffers.delete(s.id)
    s.file.ino = file.ino
    let b = buffers.get(s.id)
    if (!b || b.path !== s.file.path || b.from > s.file.at) {
      const at = s.file.at || Math.max(0,file.size-START)
      b = {path:s.file.path,from:s.file.at,next:at,partial:at > 0 && !s.file.at,items:[],calls:new Set(),pid:s.file.pid}
      buffers.set(s.id,b)
    }
    if (b.items.length && b.items[0].end <= s.file.at) b.items = b.items.filter(i => i.end > s.file.at)
    while (b.next < file.size) {
      let got
      try { got = linesFrom(b.path,b.next) } catch { return null }
      if (got.next === b.next) break
      for (const line of got.lines) {
        if (b.partial) { b.partial = false; continue } // it began in the middle of a line
        digest(b,line)
      }
      b.next = got.next
    }
    b.size = file.size
    return b
  }
  function digest(b,line) {
    const {record:r,quiet,bad,version} = readLine(line), put = item => b.items.push({at:line.at,end:line.end,pid:b.pid,...item})
    if (bad) return put({kind:'bad',version})
    const note = quiet && noteOf(r)
    if (note) return put({kind:'note',ts:Date.parse(r.timestamp),id:r.uuid ?? line.at,note})
    if (quiet || r.isSidechain === true) return
    const ts = Date.parse(r.timestamp), content = r.message.content
    if (r.type === 'user') {
      if (typeof r.promptId === 'string' && r.promptId) b.pid = r.promptId
      if (interrupted(r)) return put({kind:'interrupt',ts,pid:b.pid})
      for (const c of Array.isArray(content) ? content : [])
        if (c.type === 'tool_result' && typeof c.tool_use_id === 'string') put({kind:'result',ts,call:c.tool_use_id,record:r,block:c})
      return
    }
    // An error the CLI made into words is told by its StopFailure, which knows less of it than this line;
    // an empty filler was said by nobody.
    const failed = errorLine(r)
    if (failed) return put({kind:'failure',ts,failed})
    if (r.message.model === '<synthetic>') return
    ;(Array.isArray(content) ? content : [{type:'text',text:content}]).forEach((c,i) => {
      if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) put({kind:'text',ts,id:`${r.uuid ?? line.at}:${i}`,text:c.text})
      else if (c.type === 'tool_use' && typeof c.id === 'string') { b.calls.add(c.id); put({kind:'use',ts,call:c.id,input:c.input}) }
    })
  }

  const turnOf = (s,pid) => pid ? store.q('SELECT key FROM native_turn WHERE seat=? AND pid=?').get(s.seat,pid)?.key ??
    (s.follow?.pid === pid ? s.follow.turn : undefined) : s.turn ?? undefined
  const fresh = at => clock() - at < HOLD

  // Takes what has been read, in the order of the file, as far as the events have come.
  function eat(s,all = false) {
    const b = load(s)
    if (!b) return
    for (const item of b.items) {
      if (item.end <= s.file.at) continue
      if (!take(s,item,all)) return
      s.file.at = item.end; s.file.pid = item.pid
      if (item.ts) s.file.last = item.ts
    }
    s.file.at = b.next; s.file.pid = b.pid
  }
  function take(s,item,all) {
    if (item.kind === 'bad') {
      s.file.bad++
      store.set(s,JSON.stringify([s.file.path,'unread']),{kind:'status',tone:'warning',text:unreadWords(s.file.bad,item.version)},clock(),s.turn)
      return true
    }
    if (!(item.ts >= s.file.since)) return true
    const wait = !all && fresh(item.ts)
    if (item.kind === 'use') return steps.fill(s,item.call,{input:item.input,path:s.file.path,at:item.at}) || !wait
    if (item.kind === 'result') { steps.fill(s,item.call,{result:item,path:s.file.path,at:item.at}); return true }
    if (item.kind === 'note') { store.set(s,JSON.stringify([s.seat,item.id,'note']),{kind:'status',...item.note},item.ts,s.turn); return true }
    if (item.kind === 'failure') { s.failed = {pid:item.pid,line:item.failed}; return true }
    const turn = turnOf(s,item.pid)
    if (item.kind === 'interrupt') {
      if (turn && turn === s.turn) endTurn(s,'interrupted',item.ts,'cancellation')
      return true
    }
    if (turn === undefined && wait) return false
    const words = squeeze(item.text)
    // The hook had to speak for the file, which now says the same.
    if (s.fallback && s.fallback.pid === item.pid && s.fallback.words.includes(words)) return true
    store.set(s,JSON.stringify([s.seat,item.id,'said']),message('assistant',item.text),item.ts,turn ?? null)
    s.said = s.said?.pid === item.pid ? {pid:item.pid,words:[...s.said.words,words].slice(-8)} : {pid:item.pid,words:[words]}
    return true
  }
  // Whether the last words of a turn, as its Stop tells them, are what the file said last.
  function covered(s,e,ahead = []) {
    let left = squeeze(e.payload.last_assistant_message)
    const words = [...s.said?.pid === e.promptId ? s.said.words : [],...ahead.filter(i => i.kind === 'text' && i.pid === e.promptId).map(i => squeeze(i.text))]
    for (let n = words.length; n-- > 0 && left && left.endsWith(words[n]);) left = left.slice(0,-words[n].length)
    return !left
  }

  /** Before an event is reduced. False: the file is still behind, ask again a little later. */
  function before(s,e,over) {
    follow(s,e)
    eat(s)
    if (over || !s.file || !fresh(e.at)) return true
    const b = buffers.get(s.id)
    if (!b || e.payload.transcript_path !== s.file.path || !sizeOf(s.file.path)) return true
    if (e.disposition === 'tool_start' && !e.payload.agent_id && typeof e.payload.tool_use_id === 'string') return b.calls.has(e.payload.tool_use_id)
    if (STOPS.has(e.disposition) && typeof e.payload.last_assistant_message === 'string') {
      const ahead = b.items.filter(i => i.end > s.file.at && i.pid === e.promptId)
      return !ahead.length && covered(s,e)
    }
    if (e.disposition === 'stop_failure') return !!failed(s,e)
    return true
  }
  /** What the file says of the failure an event tells of, or null. */
  const failed = (s,e) => s.failed && s.failed.pid === (e.promptId ?? s.pid) ? s.failed.line : null
  /** At a Stop: true when its last words already stand in the chat. */
  function told(s,e) {
    if (s.file && covered(s,e)) return true
    s.fallback = {pid:e.promptId,words:squeeze(e.payload.last_assistant_message)}
    return false
  }
  /** Whether there is something to look at although no event came. */
  function waiting(s) {
    const b = buffers.get(s.id), file = b && s.file && sizeOf(s.file.path)
    return !!file && (file.size !== b.size || b.next > s.file.at)
  }
  return {before,eat,told,failed,waiting,forget:id => buffers.delete(id)}
}
