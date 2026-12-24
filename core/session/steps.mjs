import { createHash } from 'node:crypto'
import { describeOutput, toolOutput } from '../seat/tool-events.mjs'
import { lineAt, readLine } from './transcript.mjs'

const usable = value => typeof value === 'string' && value.trim().length > 0
const HEAD = 16 * 1024 // of an output or an input that is kept with the row; the rest stays in the CLI's file
const WHOLE = 8 * 1024 * 1024 // the most of either that one answer carries
const toolKinds = new Set(['tool_start','tool_end','tool_failed'])

function head(text,limit) {
  const all = Buffer.from(text)
  if (all.length <= limit) return text
  let end = limit
  while (end > 0 && (all[end] & 0xc0) === 0x80) end--
  return all.toString('utf8',0,end)
}
const inputSize = input => Buffer.byteLength(JSON.stringify(input) ?? '')
// What a step gave back, as text. For a command and a file that is what they printed; for any other tool
// it is what the CLI showed its model.
function resultText({record,block},name) {
  const r = record.toolUseResult
  if (block.is_error !== true && ['Bash','Read'].includes(name)) {
    const plain = [...toolOutput({hook_event_name:'PostToolUse',tool_name:name,tool_response:r})].join('')
    if (typeof r?.stdout === 'string' || typeof r?.file?.content === 'string') return plain
  }
  if (typeof block.content === 'string') return block.content
  return (Array.isArray(block.content) ? block.content : [])
    .map(c => c?.type === 'text' && typeof c.text === 'string' ? c.text : c?.type === 'image' ? '[圖片]' : '').filter(Boolean).join('\n')
}

export function createSteps(store) {
  // Only running keys live here, not a duplicate history. Journal writes and
  // updates to this index are in the same transaction as the driver's offset.
  store.db.exec(`CREATE TABLE IF NOT EXISTS running_tools(
    sid TEXT NOT NULL, key TEXT NOT NULL, turn TEXT, pid TEXT, PRIMARY KEY(sid,key)) STRICT;
    CREATE TABLE IF NOT EXISTS tool_lines(
    sid TEXT NOT NULL, key TEXT NOT NULL, path TEXT NOT NULL, used INTEGER, answered INTEGER, PRIMARY KEY(sid,key)) STRICT;`)
  const written = (s,key) => store.q('SELECT * FROM tool_lines WHERE sid=? AND key=?').get(s.id,key)
  const forget = (s,key) => store.q('DELETE FROM running_tools WHERE sid=? AND key=?').run(s.id,key)
  const nativeTurn = (s,e) => e.promptId && store.q('SELECT key FROM native_turn WHERE seat=? AND cli=? AND pid=?')
    .get(s.seat,e.sessionId,e.promptId)?.key

  function observe(s,e) {
    if (!toolKinds.has(e.disposition)) return false
    const p = e.payload, call = usable(p.tool_use_id) ? p.tool_use_id : null
    // A missing or blank provider ID cannot pair two different hook files.
    const key = JSON.stringify([s.seat,call ?? e.id,call ? 'tool' : 'unpaired-tool'])
    const old = store.entry(s,key), start = e.disposition === 'tool_start'
    if (old && (start || (old.body.state !== 'running' && old.body.endedAs !== 'unverifiable'))) return true
    const turn = nativeTurn(s,e) || s.turn || null
    const name = usable(p.tool_name) ? p.tool_name : old?.body.name ?? '未知工具'
    const body = {kind:'tool-call',name,...(call ? {callId:call} : {})}, file = old && written(s,key)
    if (file?.used != null) body.input = old.body.input
    else if (Object.hasOwn(p,'tool_input')) body.input = p.tool_input
    else if (old && Object.hasOwn(old.body,'input')) body.input = old.body.input
    const linkage = {}
    if (usable(p.agent_id) && !old?.agentId) linkage.agentId = p.agent_id
    if (p._truncated) linkage.shortened = true
    if (start) {
      // A late start with proof its owning turn ended cannot start a spinner.
      if (turn && store.entry(s,turn)?.body.state !== 'running') {
        body.state = 'failed'; body.endedAs = 'unverifiable'
      } else {
        body.state = 'running'
        store.q('INSERT INTO running_tools VALUES(?,?,?,?)').run(s.id,key,turn,e.promptId)
      }
    } else {
      const failed = e.disposition === 'tool_failed'
      body.state = failed ? 'failed' : 'completed'
      if (failed && p.is_interrupt === true) body.endedAs = 'interrupted'
      if (Number.isFinite(p.duration_ms) && p.duration_ms >= 0) body.durationMs = p.duration_ms
      // The CLI's own file has the output as it was; the event has a shortened copy.
      if (file?.answered != null) body.output = old.body.output
      else if (failed ? typeof p.error === 'string' : Object.hasOwn(p,'tool_response')) {
        // If the terminal event omitted its tool name, the seat bounded
        // generic JSON. Never combine that digest with a different projection.
        const fact = p._originalOutput ? p : {...p,tool_name:name}
        const preview = [...toolOutput(fact)].join('')
        const head = preview.slice(0,p._outputPrefix ?? preview.length)
        const original = p._originalOutput ?? describeOutput(fact)
        const truncated = Buffer.byteLength(head) !== original.byteLength
        body.output = {head,...original,truncated}
      }
      forget(s,key)
    }
    store.set(s,key,body,e.at,turn,linkage)
    return true
  }

  // What the CLI's file says of a call: its whole input, or its whole output. False when no event told of
  // the call yet. Only a beginning is kept here, with the place in the file where the rest stands.
  function fill(s,call,{input,result,path,at}) {
    const key = JSON.stringify([s.seat,call,'tool']), old = store.entry(s,key)
    if (!old) return false
    const body = {...old.body}, linkage = {}
    if (result) {
      const text = resultText(result,body.name), digest = createHash('sha256').update(text).digest('hex')
      const first = head(text,HEAD), byteLength = Buffer.byteLength(text), truncated = first.length !== text.length
      body.output = {head:first,byteLength,digest,truncated}
      if (truncated) linkage.shortened = true
    } else if (inputSize(input) <= HEAD) body.input = input
    else linkage.shortened = true
    store.q(`INSERT INTO tool_lines VALUES(?,?,?,?,?) ON CONFLICT(sid,key) DO UPDATE SET path=excluded.path,
      used=coalesce(excluded.used,used), answered=coalesce(excluded.answered,answered)`)
      .run(s.id,key,path,result ? null : at,result ? at : null)
    if (!linkage.shortened && old.shortened && !body.output?.truncated && (result ? written(s,key).used != null : body.output)) linkage.shortened = false
    store.set(s,key,body,old.observedAt,null,linkage)
    return true
  }
  // One row with nothing left out, read from the CLI's file again. Null when that file no longer has it.
  function whole(s,row) {
    const place = row.body.kind === 'tool-call' && written(s,row.itemId)
    if (!place) return row
    const body = {...row.body}
    let left = false
    const record = at => { try { const text = at == null ? null : lineAt(place.path,at); return text && readLine({text}).record } catch { return null } }
    const part = (r,kind,id) => Array.isArray(r?.message?.content) && r.message.content.find(c => c.type === kind && c[id] === body.callId)
    if (place.used != null) {
      const use = part(record(place.used),'tool_use','id')
      if (use && inputSize(use.input) <= WHOLE) body.input = use.input
      else left = true
    }
    if (place.answered != null) {
      const r = record(place.answered), block = part(r,'tool_result','tool_use_id')
      if (block) {
        const text = resultText({record:r,block},body.name), first = head(text,WHOLE)
        body.output = {...body.output,head:first,truncated:first.length !== text.length}
      } else if (body.output?.truncated) return null
    }
    const {shortened:_old,...rest} = row
    return {...rest,...(left || body.output?.truncated ? {shortened:true} : {}),body}
  }

  function close(s,at,where = '',args = []) {
    for (const {key} of store.q('SELECT key FROM running_tools WHERE sid=?'+where).all(s.id,...args)) {
      const row = store.entry(s,key)
      store.set(s,key,{...row.body,state:'failed',endedAs:'unverifiable'},at)
      forget(s,key)
    }
  }
  // A thread-scoped call has no owner turn; close it on evidence for its
  // prompt, or the next observed end if there was no prompt ID at all.
  function onStop(s,e) {
    if (!['Stop','StopFailure'].includes(e.name) ||
        !['owner_stop','outbox_stop','followup_stop','stop_failure','other_prompt'].includes(e.disposition)) return
    close(s,e.at,' AND turn IS NULL AND (pid IS NULL OR pid IS ?)',[e.promptId])
    const turn = nativeTurn(s,e)
    if (turn) close(s,e.at,' AND turn=?',[turn])
  }

  return {observe,onStop,fill,whole,closeAll:close,closeTurn:(s,at,turn) => close(s,at,' AND turn=?',[turn])}
}
