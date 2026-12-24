import { isDeepStrictEqual } from 'node:util'
import { readSpool } from './hooks.mjs'

// Text of more than one line reaches the CLI as a paste, and the CLI reports a prompt that is one paste
// and nothing else inside a pair of tags with one random id (seen with the real CLI, 2026-12-24):
//   "\n\n<pasted_content id=\"64d5\">\n…\n</pasted_content id=\"64d5\">\n"
// What was typed is what is between them. Anything around the tags means the person wrote more.
const PASTE = /^\s*<pasted_content id="([^"\n]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">\s*$/u
export function typed(prompt) {
  const paste = typeof prompt === 'string' && prompt.match(PASTE)
  // Two pastes with one id would also fit the pattern; only a single one is taken apart.
  return paste && !paste[2].includes('pasted_content id="' + paste[1] + '">') ? paste[2] : prompt
}

// A shared boilerplate prefix alone is not enough. For a long expanded or
// truncated input, one whole normalized string must be the other's prefix.
export function matchesPrompt(original, submitted) {
  if (typeof original !== 'string' || typeof submitted !== 'string') return false
  const a = original.replace(/\s/gu, ''), b = typed(submitted).replace(/\s/gu, '')
  if (!a || !b) return false
  if (a === b) return true
  const [short, long] = a.length <= b.length ? [a,b] : [b,a]
  return [...short].length >= 96 && long.startsWith(short)
}

export function createSeatDriver({ store, terminal, spool, clock = Date.now, limits = {} }) {
  const timeout = limits.eventTimeoutMs ?? 5 * 60_000
  if (!Number.isSafeInteger(timeout) || timeout < 1) throw Error('invalid eventTimeoutMs')
  const sawPermissionBlock = new Set(), freshPermission = new Set()
  const settleMs = limits.settleMs ?? 3000
  if (!Number.isSafeInteger(settleMs) || settleMs < 0) throw Error('invalid settleMs')
  const listeners = new Set()
  store.recoverSending(clock())
  let running
  // Changes become visible only after their SQLite transaction has committed.
  function change(fn) {
    const notices = []
    const notify = (type, seatId, id) => notices.push({ type, seatId, ...(id == null ? {} : { id }) })
    const value = store.transaction(() => fn(notify))
    for (const msg of notices) for (const listen of [...listeners]) {
      try { listen({ ...msg }) } catch { /* a disconnected subscriber cannot change delivery */ }
    }
    return value
  }
  function editSeat(notify, id, patch) {
    const old = store.seat(id)
    if (!Object.keys(patch).some(k => !isDeepStrictEqual(patch[k], old[k]))) return
    const now = clock()
    store.updateSeat(id, { ...patch, ...(patch.state && patch.state !== old.state ? { stateSince:now } : {}), updatedAt:now }); notify('seat', id)
  }
  function editItem(notify, row, patch) {
    store.updateItem(row.id, { ...patch, updatedAt:clock() }); notify('outbox', row.seatId, row.id)
  }
  function halt(notify, seatId, reason, status = 'unknown') {
    store.breakChain(seatId)
    const row = store.active(seatId)
    if (row) editItem(notify, row, { status, reason })
    editSeat(notify, seatId, { state:'stuck', fault:reason })
  }
  function reduce(notify, envelope) {
    const { seat:id, event:e, at } = envelope, s = store.seat(id)
    if (!s?.hooks) return 'unbound'
    const session = e.session_id, name = e.hook_event_name
    const pid = typeof e.prompt_id === 'string' && e.prompt_id.length ? e.prompt_id : null
    if (typeof session !== 'string' || !session) return 'missing_session'
    const active = store.active(id)
    const hook = (v, promptId = s.promptId) => editSeat(notify, id, { hookState:v, promptId,
      ...(v !== 'permission' ? { permission:null } : {}),
      ...(store.seat(id).fault ? {} : { state:v }) })
    const metadata = () => {
      const patch = {}
      for (const [field, key] of [['transcriptPath','transcript_path'], ['cwd','cwd'], ['model','model']]) {
        if (typeof e[key] === 'string') patch[field] = e[key]
      }
      editSeat(notify, id, patch)
    }
    if (name === 'SessionStart') {
      if (store.seen(id, session, name)) return 'duplicate_session'
      store.breakChain(id); store.unhold(id)
      if (active) halt(notify, id, 'session_replaced')
      editSeat(notify, id, { sessionId:session, subagents:[] })
      metadata()
      hook('idle', null); return 'session_start'
    }
    if (s.sessionId !== session || s.hookState === 'ended') return 'inactive_session'
    if (name === 'SubagentStop' && !s.subagents.some(a => a.id === e.agent_id)) return 'unmatched_subagent'
    metadata()
    switch (name) {
      case 'UserPromptSubmit': {
        if (pid && store.seen(id, session, name, pid)) return 'duplicate_submit'
        const continuation = typeof e.prompt === 'string' && e.prompt.startsWith('<task-notification>')
        const guard = store.settle(id)
        if (guard && continuation && guard.untilMs !== null && clock() < guard.untilMs) store.hold(id, null)
        else if (guard) store.unhold(id)
        if (typeof e.prompt === 'string' && !continuation) editSeat(notify, id, { prompt:typed(e.prompt) })
        hook('busy', pid)
        if (pid && active?.status === 'sent' && active.sessionId === session && !active.promptId &&
            at >= active.sendAt && !active.reason && matchesPrompt(active.body, e.prompt)) {
          editItem(notify, active, { promptId:pid }); return 'outbox_submit'
        }
        const chain = store.chain(id)
        if (!active && pid && chain && !chain.pid && continuation) {
          store.anchor(id, chain.target, pid); return 'followup_submit'
        }
        store.breakChain(id)
        // Once a different prompt intervenes, don't claim a later identical
        // human prompt as ours. The still-uncertain sent row can time out.
        if (active && !active.promptId) editItem(notify, active, { reason:'other_submit' })
        return 'owner_turn'
      }
      case 'PermissionRequest':
      case 'Notification':
        if (name === 'Notification' && e.notification_type && e.notification_type !== 'permission_prompt') return 'notification'
        if (pid && s.promptId && pid !== s.promptId) return 'other_prompt'
        if (name === 'PermissionRequest') {
          const input = JSON.stringify(e.tool_input) ?? null
          const chars = input && Array.from(input)
          editSeat(notify, id, { permission:{ tool:typeof e.tool_name === 'string' ? e.tool_name : null,
            input:chars?.length > 4096 ? chars.slice(0, 4095).join('') + '…' : input } })
        }
        if (s.hookState !== 'permission' || name === 'PermissionRequest') sawPermissionBlock.delete(id)
        freshPermission.add(id)
        hook('permission'); return 'permission'
      case 'SubagentStart':
        if (typeof e.agent_id !== 'string' || !e.agent_id || (pid && pid !== s.promptId)) return 'other_prompt'
        if (!s.subagents.some(a => a.id === e.agent_id)) {
          if (s.promptId) store.hold(id, null)
          editSeat(notify, id, { subagents:[...s.subagents, { id:e.agent_id,
            agentType:typeof e.agent_type === 'string' ? e.agent_type : null, startedAt:clock() }] })
        }
        return 'subagent_start'
      case 'SubagentStop':
        editSeat(notify, id, { subagents:s.subagents.filter(a => a.id !== e.agent_id) })
        return 'subagent_stop'
      case 'Stop': {
        if (!pid) return 'missing_prompt'
        const mine = active?.status === 'sent' && active.sessionId === session && active.promptId === pid
        if (mine) {
          if (typeof e.last_assistant_message === 'string') {
            editItem(notify, active, { status:'answered', reply:e.last_assistant_message })
            if (s.promptId === pid) store.anchor(id, active.id)
          }
          else halt(notify, id, 'missing_reply')
        }
        const chain = store.chain(id)
        const follows = !mine && s.promptId === pid && chain?.pid === pid
        if (follows) {
          const item = store.item(chain.target)
          if (typeof e.last_assistant_message === 'string') {
            editItem(notify, item, { followUps:[...item.followUps, { at:clock(), text:e.last_assistant_message }] })
            store.anchor(id, item.id)
          } else store.breakChain(id)
        }
        if (s.promptId === pid) {
          if (store.settle(id)?.untilMs === null) store.hold(id, clock() + settleMs)
          editSeat(notify, id, { lastMessage:typeof e.last_assistant_message === 'string' ? e.last_assistant_message : null })
          hook('idle', null)
        }
        return mine ? 'outbox_stop' : follows ? 'followup_stop' : s.promptId === pid ? 'owner_stop' : 'other_prompt'
      }
      case 'StopFailure':
        if (pid && store.seen(id, session, name, pid)) return 'duplicate_failure'
        halt(notify, id, 'stop_failure', active?.promptId && active.promptId === pid ? 'failed' : 'unknown')
        if (!s.promptId || s.promptId === pid) {
          if (store.settle(id)?.untilMs === null) store.hold(id, clock() + settleMs)
          hook('idle', null)
        }
        return 'stop_failure'
      case 'SessionEnd':
        store.breakChain(id); store.unhold(id)
        if (active) halt(notify, id, 'session_ended')
        editSeat(notify, id, { subagents:[] }); hook('ended', null); return 'session_end'
      default: return 'observed'
    }
  }
  function collect() {
    if (!spool) return []
    return readSpool(spool, (envelope, file) => change(notify => {
      if (!store.hasFile(file)) store.record(file, envelope, reduce(notify, envelope))
    })).warnings
  }
  async function advance(id, warnings) {
    const seat = store.seat(id)
    let facts
    try { facts = await terminal.inspect(seat.handle) } catch { facts = null }
    // Include hooks published while inspect() was awaited, before claiming a row.
    warnings.push(...collect())
    const row = change(notify => {
      let s = store.seat(id)
      const active = store.active(id)
      if (s.fault || s.hookState === 'ended') return
      if (facts?.alive === false) {
        store.breakChain(id)
        if (s.state === 'blocked') {
          if (active) editItem(notify, active, { status:'unknown', reason:'terminal_gone' })
          editSeat(notify, id, { state:'ended', hookState:'ended', promptId:null, subagents:[], permission:null })
        } else halt(notify, id, 'terminal_gone')
        return
      }
      const live = facts?.alive === true, idle = live && facts.idle === true
      if (s.hookState === 'permission' && live) {
        if (facts.status === 'blocked') sawPermissionBlock.add(id)
        else if ((sawPermissionBlock.has(id) && ['idle','done','working'].includes(facts.status)) ||
            (!freshPermission.has(id) && facts.status === 'working')) {
          editSeat(notify, id, { hookState:'busy', state:'busy', permission:null })
          sawPermissionBlock.delete(id); s = store.seat(id)
        }
      }
      const waiting = s.hookState === 'permission' ? 'permission' :
        live && facts.status === 'blocked' ? 'blocked' : null
      if (active) {
        if (!s.hooks && idle && !waiting && Number.isSafeInteger(facts.turn) && facts.turn > active.turn) {
          // This backend increments its ACK turn at completion, not at paste.
          if (facts.turn !== active.turn + 1) { halt(notify, id, 'turn_gap'); return }
          editItem(notify, active, { status:'answered', reply:null })
          editSeat(notify, id, { state:'idle' }); return
        }
        // The deadline covers only the wait for a receipt: with hooks, until the CLI reports our line as
        // submitted; without them, a terminal that is idle again though no turn finished. A turn that is
        // under way may run for hours and is never timed out.
        const unreceipted = s.hooks ? !active.promptId : idle
        if (!waiting && unreceipted && clock() - active.sendAt >= timeout) { halt(notify, id, 'event_timeout'); return }
        editSeat(notify, id, { state:waiting ?? 'busy' }); return
      }
      const agree = idle && !waiting && (s.hooks ? Boolean(spool) && s.hookState === 'idle' : Number.isSafeInteger(facts.turn))
      const state = waiting ?? (agree ? 'idle' : !live ? 'unknown' :
        s.hooks && s.hookState === 'idle' ? 'idle' : s.hooks && s.hookState === 'unknown' ? 'starting' : facts.idle === false || s.hookState === 'busy' ? 'busy' : 'unknown')
      editSeat(notify, id, { state })
      if (!agree) return
      const guard = store.settle(id)
      if (guard && (guard.untilMs === null || clock() < guard.untilMs)) return
      if (guard) store.unhold(id)
      const next = store.next(id)
      if (!next) return
      store.breakChain(id)
      editItem(notify, next, { status:'sending', sessionId:s.sessionId, sendAt:clock() })
      editSeat(notify, id, { state:'busy', ...(s.hooks ? { hookState:'pending' } : {}) })
      return next
    })
    if (!row) return
    let ack
    try { ack = await terminal.send(seat.handle, row.body) }
    catch (err) {
      change(notify => {
        const refused = err?.notSent === true
        halt(notify, id, refused ? 'send_refused' : 'send_uncertain', refused ? 'failed' : 'unknown')
        // A proven pre-paste refusal did not consume the last hook-idle receipt.
        if (refused && seat.hooks) editSeat(notify, id, { hookState:'idle' })
      })
      return
    }
    change(notify => {
      if (!Number.isSafeInteger(ack?.turn) || ack.turn < 0) { halt(notify, id, 'ambiguous_ack'); return }
      editItem(notify, row, { status:'sent', turn:ack.turn })
    })
  }
  async function round() {
    freshPermission.clear()
    const warnings = collect()
    for (const { id } of store.seats()) await advance(id, warnings)
    return { warnings }
  }
  return {
    addSeat(spec) {
      return change(notify => {
        const known = store.seat(spec.id), s = store.addSeat(spec, clock())
        if (!known) notify('seat', s.id)
        return s
      })
    },
    enqueue(seatId, body, options = {}) {
      if (typeof body !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(body)) throw Error('invalid terminal text')
      return change(notify => {
        const existing = typeof options.dedupeKey === 'string' && store.byKey(seatId, options.dedupeKey)
        const row = store.enqueue(seatId, body, options, clock())
        if (!existing) notify('outbox', seatId, row.id)
        return row
      })
    },
    cancel(id) {
      return change(notify => {
        const ok = store.cancel(id, clock())
        if (ok) notify('outbox', store.item(id).seatId, id)
        return ok
      })
    },
    resume(id) {
      return change(notify => {
        const s = store.seat(id)
        if (!s) throw Error('unknown seat')
        if (s.fault) editSeat(notify, id, { state:s.hookState === 'ended' ? 'ended' : 'unknown', fault:null })
        return store.seat(id)
      })
    },
    tick() {
      running ??= Promise.resolve().then(round).finally(() => { running = null })
      return running
    },
    seats:() => store.seats(), outbox:id => store.outbox(id),
    eventsAfter:(seatId, after = 0, limit = 256) => store.eventsAfter(seatId, after, limit),
    subscribe(listener) {
      if (typeof listener !== 'function') throw Error('invalid listener')
      listeners.add(listener); return () => listeners.delete(listener)
    }
  }
}
