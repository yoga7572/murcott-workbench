import { describeOutput, toolOutput } from '../seat/tool-events.mjs'

const usable = value => typeof value === 'string' && value.trim().length > 0
const toolKinds = new Set(['tool_start','tool_end','tool_failed'])

export function createSteps(store) {
  // Only running keys live here, not a duplicate history. Journal writes and
  // updates to this index are in the same transaction as the driver's offset.
  store.db.exec(`CREATE TABLE IF NOT EXISTS running_tools(
    sid TEXT NOT NULL, key TEXT NOT NULL, turn TEXT, pid TEXT, PRIMARY KEY(sid,key)) STRICT;`)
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
    const body = {kind:'tool-call',name,...(call ? {callId:call} : {})}
    if (Object.hasOwn(p,'tool_input')) body.input = p.tool_input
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
      if (failed ? typeof p.error === 'string' : Object.hasOwn(p,'tool_response')) {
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

  return {observe,onStop,closeAll:close,closeTurn:(s,at,turn) => close(s,at,' AND turn=?',[turn])}
}
