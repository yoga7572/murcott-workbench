import { isDeepStrictEqual } from 'node:util'
import { toolDisposition } from './tool-events.mjs'
import { randomUUID } from 'node:crypto'
import { replyText, sameCall, sessionRules } from './asks.mjs'
import { ASK_LEAVES_MS, asking, readSpool, writeAnswer } from './hooks.mjs'
import { holdsCli } from '../terminal/running.mjs'
import { turnEnd } from '../session/ending.mjs'
import { typedLine } from '../session/lib/session-lib.generated.mjs'
import { missed, startedInBackground, wakeupOf } from './background.mjs'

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

// A line for the CLI itself (/clear, /cost). It opens no turn, so no hook answers for it as for a prompt.
// A command that is a prompt in disguise is reported as submitted, and is then a turn like any other.
// This one the CLI answers with a new session, so rest alone does not tell that it was done.
const isClear = row => typedLine.typedCommandName(row.body) === 'clear'
export const isCommand = row => Boolean(row) && !row.promptId && typedLine.typedCommandName(row.body) !== null
// The turn is known to be over, or was never begun: nothing can be typed twice by going on. The next
// thing the person says is reason enough. After the others somebody has to look first.
const SETTLED = new Set(['stop_failure','missing_reply','send_refused'])
// What the person said in a chat and the CLI has not got yet: a card they can change or take back. The
// queue of a room is not theirs to resume, so it never pauses.
export const isCard = row => row.status === 'queued' && row.origin?.kind === 'session'
// Why the cards wait for the person instead of following by themselves. How a turn ended is turnEnd's to
// say; these are the causes no turn's end tells of. After any other nobody knows what became of a line.
const PAUSE = { missing_reply:'error', send_refused:'not_sent', panel_open:'terminal', turn_gap:'terminal',
  terminal_gone:'ended', session_ended:'ended' }
const pauseFor = fault => PAUSE[fault] ?? 'unconfirmed'
// A line that was typed and never reported. The CLI may still report it after the seat has stopped waiting.
const DOUBT = new Set(['event_timeout','send_uncertain','delivery_interrupted','ambiguous_ack','interrupted_send'])
// How often the terminal of a seat with waiting cards is looked at for whether its CLI is still there.
const LOOK = 2000
const LINE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u

// `processes`: core/terminal/running.mjs; null from it means that nobody can tell what runs.
export function createSeatDriver({ store, terminal, spool, processes = async () => null, clock = Date.now, limits = {}, roomReady, codexObserve }) {
  const timeout = limits.eventTimeoutMs ?? 5 * 60_000
  if (!Number.isSafeInteger(timeout) || timeout < 1) throw Error('invalid eventTimeoutMs')
  const sawPermissionBlock = new Set(), freshPermission = new Set()
  const settleMs = limits.settleMs ?? 3000
  if (!Number.isSafeInteger(settleMs) || settleMs < 0) throw Error('invalid settleMs')
  const listeners = new Set()
  // Seats whose stop key was pressed and when; seats whose last command opened a screen in the terminal.
  const pressed = new Map(), panels = new Set()
  // Queued rows somebody is changing just now, by row: editor -> until. Neither they nor what follows is sent.
  const holds = new Map()
  // The rows this host typed. Of one typed by the host before it, and not reported as received by the
  // time the spool has been read, nobody can tell any more whether it arrived.
  const typedHere = new Set()
  // Seat -> whether its terminal was seen at rest at the last look. The hooks alone may say so too early.
  const rests = new Map()
  store.recoverSending(clock())
  store.recoverAsks()
  // How often something has made the cards of a seat wait, so that "Resume" ends the pause it was pressed for
  // and not one that came up while it was at work.
  const causes = new Map()
  // Seat with waiting cards -> what the last look at its terminal found: { at, busy, left }.
  const looks = new Map()
  let running
  // Changes become visible only after their SQLite transaction has committed.
  function change(fn) {
    const notices = []
    const notify = (type, seatId, id) => notices.push({ type, seatId, ...(id == null ? {} : { id }) })
    const value = store.transaction(() => {
      const value = fn(notify)
      for (const id of new Set(notices.map(n => n.seatId))) keep(notify, id)
      return value
    })
    tell(notices)
    return value
  }
  function tell(notices) {
    for (const msg of notices) for (const listen of [...listeners]) {
      try { listen({ ...msg }) } catch { /* a disconnected subscriber cannot change delivery */ }
    }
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
  const waiting = seatId => store.outbox(seatId).filter(isCard)
  // That the CLI is gone does not hide why its last turn had already made the cards wait.
  function pause(notify, seatId, why) {
    if (!waiting(seatId).length || why === 'ended' && store.seat(seatId).pause) return
    causes.set(seatId, (causes.get(seatId) ?? 0) + 1); editSeat(notify, seatId, { pause:why })
  }
  // A card at a seat that has stopped or is over waits for the person, and that is written down. What
  // stopped the seat may pass, as when a report comes late; the pause ends when they say so.
  function keep(notify, seatId) {
    const s = store.seat(seatId)
    if (s && !s.pause && (s.fault || s.hookState === 'ended')) pause(notify, seatId, s.fault ? pauseFor(s.fault) : 'ended')
  }
  const seesCli = async id => holdsCli(...await Promise.all([terminal.inspect(store.seat(id).handle), processes()]),store.seat(id).native?'codex':'claude')
  // A CLI that was killed while its cards waited says nothing, and no round looks for it. This only looks,
  // for the chat to say so: the seat stays as it is, and no round waits for the answer. A CLI that has not
  // reported its start yet is not missed.
  function look(id) {
    const s = store.seat(id), last = looks.get(id)
    if (!s.pause || !s.sessionId || !waiting(id).length) { looks.delete(id); return }
    if (last?.busy || last && clock() - last.at < LOOK) return
    const now = { at:clock(), busy:true, left:last?.left ?? false }
    looks.set(id, now)
    seesCli(id).catch(() => null).then(holds => {
      now.busy = false
      if (looks.get(id) !== now || now.left === (holds === false)) return
      now.left = holds === false; tell([{ type:'seat', seatId:id }])
    })
  }
  function giveBack(notify, seatId) {
    for (const row of store.outbox(seatId)) if (row.status === 'queued' && !isCard(row)) editItem(notify, row, { status:'cancelled' })
  }
  function held(row) {
    for (const [editor, until] of holds.get(row.id) ?? []) if (clock() >= until) holds.get(row.id).delete(editor)
    return Boolean(holds.get(row.id)?.size)
  }
  function halt(notify, seatId, reason, status = 'unknown', why = pauseFor(reason)) {
    store.breakChain(seatId); pause(notify, seatId, why)
    const row = store.active(seatId)
    if (row) editItem(notify, row, { status, reason })
    editSeat(notify, seatId, { state:'stuck', fault:reason })
  }
  // Words for the hooks that wait, once what they answer has been committed. A crash in between leaves
  // them for the next host to forget: its hooks have left with the old one.
  function deliver() {
    for (const { id, reply } of store.unsaid()) {
      try { writeAnswer(spool, id, reply) } catch { continue }
      store.said(id)
    }
  }
  // The seat waits for the person exactly as long as something it asked is open.
  function refresh(notify, id) {
    const s = store.seat(id), [first] = store.openAsks(id)
    if (!first && s.hookState !== 'permission') return
    const hookState = first ? 'permission' : s.promptId ? 'busy' : 'idle'
    let permission = null
    if (first) {
      const input = JSON.stringify(first.input) ?? null, chars = input && Array.from(input)
      permission = { tool:first.tool, input:chars?.length > 4096 ? chars.slice(0, 4095).join('') + '…' : input }
    }
    editSeat(notify, id, { hookState, permission, ...(s.fault ? {} : { state:hookState }) })
  }
  // Over without an answer from the card. A hook that still waits is told so, or it would take the hour.
  function closeAsks(notify, id, which, how) {
    let any = false
    for (const a of store.openAsks(id)) if (which(a)) {
      store.updateAsk(a.id, { waiting:a.waiting && 0, state:'closed', outcome:{ kind:how, at:clock() }, reply:a.waiting ? '' : a.reply })
      any = true
    }
    if (any) { notify('event', id); refresh(notify, id) }
    return any
  }
  const mainAsk = a => a.agentId === null, everyAsk = () => true
  function settleCommand(notify, id, row) {
    editItem(notify, row, { status:'answered', reply:null })
  }
  // A permission request of a seat nobody follows any more must not hold the CLI up.
  function receive(notify, envelope, file) {
    const { seat:id, ask, event:e } = envelope, disposition = reduce(notify, envelope, file)
    if (ask && !store.ask(ask) && spool) store.addAsk({ id:ask, seatId:id, sessionId:String(e.session_id), promptId:null, agentId:null,
      agentType:null, kind:'stray', tool:null, input:null, rules:[], askedAt:clock(), waiting:0 }),
      store.updateAsk(ask, { waiting:0, state:'closed', outcome:null, reply:'' })
    if (store.seat(id) && store.openAsks(id).length) refresh(notify, id)
    const own = store.ask(ask ?? 'seen-' + file) && disposition === 'permission' ? { _ask:ask ?? 'seen-' + file } : {}
    store.record(file, { ...envelope, event:{ ...e, ...own } }, disposition)
  }
  function reduce(notify, envelope, file) {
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
      for (const [field, key] of [['transcriptPath','transcript_path'], ['cwd','cwd'], ['model','model'], ['permissionMode','permission_mode']]) {
        if (typeof e[key] === 'string') patch[field] = e[key]
      }
      editSeat(notify, id, patch)
    }
    if (name === 'SessionStart') {
      // /compact goes on under the same session and says no more than this. The CLI also compacts by itself
      // in the middle of a turn, and that is no end of anything.
      const returning = e.source === 'resume' && s.sessionId !== session && s.hookState === 'pending' &&
        store.canResume(id,s.sessionId,at,file)
      if (!returning && store.seen(id, session, name)) {
        if (e.source !== 'compact' || !isCommand(active)) return 'duplicate_session'
        settleCommand(notify, id, active); hook('idle', null); return 'command_done'
      }
      store.breakChain(id); store.unhold(id); panels.delete(id)
      closeAsks(notify, id, everyAsk, 'ended')
      if (isCommand(active)) settleCommand(notify, id, active)
      else if (active) halt(notify, id, 'session_replaced')
      // /clear and /resume leave what runs in the background alone; only a CLI that has just come up has none.
      const fresh = !['clear','resume','compact'].includes(e.source)
      if (fresh) store.background.reset(id)
      editSeat(notify, id, { sessionId:session, subagents:[], ...(fresh ? { background:[] } : {}), ...(e.source === 'compact' ? {} : { wakeup:null }) })
      metadata()
      hook('idle', null); return 'session_start'
    }
    if (s.sessionId !== session || s.hookState === 'ended') return 'inactive_session'
    const disposition = toolDisposition(name)
    if (disposition) {
      // A committed observation, not a seat edit or an outbox receipt. A tool that has run was allowed,
      // in the terminal if not on the card; only the oldest of several like it is known to be meant.
      if (name !== 'PreToolUse') {
        const done = store.openAsks(id).find(a => sameCall(a, e))
        if (done) closeAsks(notify, id, a => a.id === done.id, 'terminal')
      }
      // A Stop hook of the person's own may send the CLI on after its Stop. Nothing is submitted then: the
      // next tool of the same turn is what tells that it is at work again, until it stops once more.
      if (!e.agent_id && pid && !s.promptId && s.hookState === 'idle') {
        const last = store.lastTurn(id, session)
        if (last?.name === 'Stop' && last.promptId === pid && (at > last.at || at === last.at && file > last.file)) {
          store.unhold(id); hook('busy', pid)
        }
      }
      // Known at once, since a turn that is cut short has no Stop to tell of it.
      const left = name === 'PostToolUse' && startedInBackground(e)
      if (left && s.fault !== 'terminal_gone' && store.background.start(id,e,left.id,at,file,s.promptId) &&
          !s.background.some(b => b.id === left.id)) editSeat(notify, id, { background:[...s.background, left] })
      const wakeup = name === 'PostToolUse' ? wakeupOf(e) : undefined
      if (wakeup !== undefined && s.fault !== 'terminal_gone') editSeat(notify, id, { wakeup })
      notify('event', id); return disposition
    }
    if (name === 'SubagentStop' && typeof e.agent_id === 'string' && e.agent_id) closeAsks(notify, id, a => a.agentId === e.agent_id, 'ended')
    if (name === 'SubagentStop' && !s.subagents.some(a => a.id === e.agent_id)) return 'unmatched_subagent'
    if (name === 'Stop' && e.agent_id) return 'other_prompt'
    metadata()
    switch (name) {
      case 'UserPromptSubmit': {
        if (pid && store.seen(id, session, name, pid)) return 'duplicate_submit'
        closeAsks(notify, id, mainAsk, 'terminal'); panels.delete(id)
        const continuation = typeof e.prompt === 'string' && e.prompt.startsWith('<task-notification>')
        const guard = store.settle(id)
        if (guard && continuation && guard.untilMs !== null && clock() < guard.untilMs) store.hold(id, null)
        else if (guard) store.unhold(id)
        if (typeof e.prompt === 'string' && !continuation) editSeat(notify, id, { prompt:typed(e.prompt) })
        // The time it set itself has come. What the person says before that leaves it standing.
        if (s.wakeup && at >= s.wakeup.at - 1000) editSeat(notify, id, { wakeup:null })
        hook('busy', pid)
        if (pid && active?.status === 'sent' && active.sessionId === session && !active.promptId &&
            at >= active.sendAt && !active.reason && matchesPrompt(active.body, e.prompt)) {
          editItem(notify, active, { promptId:pid }); return 'outbox_submit'
        }
        // Said to be received only now, after it was given up on: the same line, and no longer in doubt.
        const late = pid && !continuation && store.outbox(id).findLast(r => DOUBT.has(r.reason) && r.status === 'unknown' && !r.promptId &&
          r.sessionId === session && at >= r.sendAt && matchesPrompt(r.body, e.prompt) && !store.submitted(id, session, r.sendAt))
        if (late) {
          editItem(notify, late, { promptId:pid })
          if (DOUBT.has(s.fault)) editSeat(notify, id, { fault:null, state:'busy' })
          return 'outbox_submit'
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
        const agentId = name === 'PermissionRequest' && typeof e.agent_id === 'string' && e.agent_id ? e.agent_id : null
        // A subagent goes on under the prompt that started it, whatever the person has said since.
        if (pid && s.promptId && pid !== s.promptId && !agentId) return 'other_prompt'
        if (name === 'PermissionRequest') {
          const tool = typeof e.tool_name === 'string' ? e.tool_name : null
          // The agent itself asks one thing at a time.
          if (!agentId) closeAsks(notify, id, mainAsk, 'terminal')
          store.addAsk({ id:envelope.ask ?? 'seen-' + file, seatId:id, sessionId:session, promptId:pid, agentId,
            agentType:typeof e.agent_type === 'string' && e.agent_type ? e.agent_type : null,
            kind:tool === 'AskUserQuestion' ? 'question' : tool === 'ExitPlanMode' ? 'plan' : 'tool', tool, input:e.tool_input,
            rules:sessionRules(e.permission_suggestions), askedAt:clock(), waiting:envelope.ask ? 1 : null })
          if (!agentId) sawPermissionBlock.delete(id)
          refresh(notify, id)
        } else {
          // The reminder comes seconds late, and what it is about may have been answered by now.
          if (store.asked(id, session, pid ?? s.promptId) || store.openAsks(id).length) return 'notification'
          if (s.hookState !== 'permission') sawPermissionBlock.delete(id)
        }
        freshPermission.add(id)
        if (name === 'Notification') hook('permission')
        return 'permission'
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
        // The CLI's own list of what goes on after the turn, whole each time. When one of them ends, the
        // CLI takes another turn to hear of it, and that turn's Stop leaves it out.
        if (!pid) return 'missing_prompt'
        if (Array.isArray(e.background_tasks))
          editSeat(notify, id, { background:store.background.snapshot(id,e,s.background,at,file,s.promptId) })
        if (s.promptId === pid) closeAsks(notify, id, mainAsk, 'terminal')
        const mine = active?.status === 'sent' && active.sessionId === session && active.promptId === pid
        if (mine) {
          // A room needs the words themselves; a chat reads them from the CLI's own file.
          if (typeof e.last_assistant_message === 'string' || active.origin?.kind === 'session') {
            editItem(notify, active, { status:'answered', reply:e.last_assistant_message ?? null })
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
        // Of an earlier turn, and not of the message that is still under way here.
        if (e.agent_id || (pid && s.promptId && pid !== s.promptId && active?.promptId !== pid)) return 'other_prompt'
        if (pid && store.seen(id, session, name, pid)) return 'duplicate_failure'
        if (!s.promptId || s.promptId === pid) closeAsks(notify, id, mainAsk, 'ended')
        halt(notify, id, 'stop_failure', active?.promptId && active.promptId === pid ? 'failed' : 'unknown',
          turnEnd({ name, payload:e }))
        if (!s.promptId || s.promptId === pid) {
          if (store.settle(id)?.untilMs === null) store.hold(id, clock() + settleMs)
          hook('idle', null)
        }
        return 'stop_failure'
      // The turn was cut short: Esc in the terminal, the stop button, or a card dismissed. The CLI is back
      // at its prompt. One that comes after the turn's own end changes nothing.
      case 'Interrupt': {
        const mine = active?.status === 'sent' && active.sessionId === session && active.promptId && (!pid || active.promptId === pid)
        if (!mine && (!s.promptId || (pid && pid !== s.promptId))) return 'late_interrupt'
        // With the stop button that was settled at the press: what was said after it is meant to be sent.
        if (!pressed.has(id)) pause(notify, id, turnEnd({ name, payload:e }))
        pressed.delete(id); store.breakChain(id)
        closeAsks(notify, id, mainAsk, 'stopped')
        if (mine) editItem(notify, active, { status:'failed', reason:'interrupted' })
        if (store.settle(id)?.untilMs === null) store.hold(id, clock() + settleMs)
        editSeat(notify, id, { wakeup:null }) // the CLI calls it off with the turn
        hook('idle', null); return 'interrupt'
      }
      case 'SessionEnd':
        store.breakChain(id); store.unhold(id)
        closeAsks(notify, id, everyAsk, 'ended')
        // Another conversation in the same CLI; its SessionStart follows. What was under way is over with
        // the old one, by the person's own command, and the seat goes on.
        if (e.reason === 'clear' || e.reason === 'resume') {
          if (isCommand(active)) settleCommand(notify, id, active)
          else if (active) { pause(notify, id, 'unconfirmed'); editItem(notify, active, { status:'unknown', reason:'session_replaced' }) }
          editSeat(notify, id, { subagents:[] }); hook('pending', null)
          return 'session_end'
        }
        if (active) halt(notify, id, 'session_ended')
        store.background.reset(id)
        editSeat(notify, id, { subagents:[], background:[], wakeup:null }); hook('ended', null); return 'session_end'
      default: return 'observed'
    }
  }
  function collect(onlySeat) {
    if (!spool) return []
    return readSpool(spool, (envelope, file) => change(notify => {
      if (!store.hasFile(file)) receive(notify, envelope, file)
    }), onlySeat).warnings
  }
  // Native Codex room seats don't consume Claude hook envelopes. A durable
  // rollout cursor, the exact pasted prompt, and its native turn ID form the
  // receipt. Neither an idle terminal nor a different owner's turn is an answer.
  function codexClaim(notify,id,facts,seen) {
    const s=store.seat(id)
    let active=store.active(id), completed=false
    let n={...s.native}
    rests.delete(id)
    if(s.hookState==='ended')return
    if(facts?.alive===false) {
      if(active)halt(notify,id,'terminal_gone')
      editSeat(notify,id,{hookState:'ended',state:'ended'});return
    }
    if(s.fault)return
    const refused=reason=>{
      const next=store.next(id)
      if(!active && next)editItem(notify,next,{status:'failed',reason})
      halt(notify,id,reason)
    }
    if(seen?.changed) { refused('codex_conversation_changed');return }
    const waiting=facts?.status==='blocked'
    if(!seen) {
      if(active && !active.promptId && !waiting && facts?.idle===true && clock()-active.sendAt>=timeout)
        halt(notify,id,'event_timeout')
      else editSeat(notify,id,{state:waiting?'blocked':active?'busy':'unknown'})
      return
    }
    if(seen.id && ((!n.expected && store.nativeOwners(seen.id).some(owner=>owner!==id)) ||
        store.seats().some(x=>x.id!==id && x.native && x.sessionId===seen.id &&
          x.hookState!=='ended' && x.fault!=='terminal_gone'))) {
      refused('codex_conversation_conflict');return
    }
    if(seen.preexisting){refused('codex_preexisting_conversation');return}
    n={...n,pid:seen.pid,...(seen.id&&{identity:seen.identity,cursor:seen.cursor})}
    const sessionId=seen.id??s.sessionId
    const fail=reason=>{
      editSeat(notify,id,{native:n,cwd:n.cwd,...(sessionId&&{sessionId,transcriptPath:seen.path??s.transcriptPath})})
      halt(notify,id,reason)
    }
    for(const record of seen.records) {
      const p=record?.payload
      if(!p)continue
      if(record.type==='turn_context' && p.turn_id===n.turn && p.cwd!==n.cwd) {fail('codex_conversation_changed');return}
      if(record.type!=='event_msg')continue
      const turn=typeof p.turn_id==='string'&&p.turn_id
      if(p.root_turn_id && p.root_turn_id!==turn)continue
      if(p.thread_id && p.thread_id!==sessionId)continue
      if(p.type==='task_started' && turn) {
        if(active && n.turn && n.turn!==turn) {fail('codex_other_turn');return}
        n.turn=turn;n.matched=false;n.reply=null
        continue
      }
      if(!n.turn || turn && turn!==n.turn)continue
      const item=p.type==='item_completed'&&p.item
      let prompt
      if(item?.type==='UserMessage' && Array.isArray(item.content)&&item.content.every(c=>c.type==='text'&&typeof c.text==='string'))
        prompt=item.content.map(c=>c.text).join('')
      if(p.type==='user_message'&&typeof p.message==='string')prompt=p.message
      if(prompt!==undefined&&active) {
        if(prompt!==active.body || (active.promptId&&active.promptId!==n.turn)) {fail('codex_other_turn');return}
        n.matched=true
        editItem(notify,active,{sessionId,promptId:n.turn})
      }
      if(item?.type==='AgentMessage'&&item.phase==='final_answer'&&Array.isArray(item.content)&&item.content.every(c=>['text','Text'].includes(c.type)&&typeof c.text==='string'))
        n.reply=item.content.map(c=>c.text).join('')
      if(p.type==='task_complete'||p.type==='turn_aborted'){
        if(!turn)continue
        if(active) {
          if(!n.matched) {fail('codex_unconfirmed_prompt');return}
          const reply=n.reply??p.last_agent_message
          if(p.type==='turn_aborted')editItem(notify,active,{status:'failed',reason:'interrupted'})
          else if(typeof reply==='string'&&reply.trim()) {
            editItem(notify,active,{status:'answered',reply})
            editSeat(notify,id,{lastMessage:reply})
          } else {fail('missing_reply');return}
        }
        n.turn=null;n.matched=false;n.reply=null;pressed.delete(id)
        // Later unrelated turns in this very same read must not be attached
        // to the receipt just settled.
        if(active){active=null;completed=true}
      }
    }
    editSeat(notify,id,{native:n,cwd:n.cwd,...(sessionId&&{sessionId,transcriptPath:seen.path??s.transcriptPath})})
    if(active || completed) {
      const current=store.active(id)
      if(current && !current.promptId && !waiting && facts?.idle===true && clock()-active.sendAt>=timeout)
        halt(notify,id,'event_timeout')
      else editSeat(notify,id,{state:waiting?'blocked':current||n.turn?'busy':'idle',
        hookState:current||n.turn?'busy':'idle'})
      return
    }
    // A lazy new rollout is allowed only with a positively identified foreground
    // Codex in the exact directory and a positive backend idle observation.
    const agree=!waiting && facts?.idle===true && ['idle','done'].includes(facts.status) &&
      seen.caughtUp===true && !n.turn && (!n.expected||sessionId===n.expected)
    editSeat(notify,id,{state:waiting?'blocked':agree?'idle':n.turn?'busy':'unknown',hookState:agree?'idle':n.turn?'busy':'unknown'})
    rests.set(id,agree)
    if(!agree||pressed.has(id))return
    const next=store.next(id)
    if(!next||s.pause||held(next))return
    if(!n.room || next.origin?.kind!=='room')return
    if(next.origin.projectKey)try {
      if(roomReady?.(next)!==true)return
    }catch(error){
      editItem(notify,next,{status:'failed',reason:error?.code==='groupTurnInactive'?
        'This group request or member is no longer active.':'roomProjectChanged'})
      return
    }
    editItem(notify,next,{status:'sending',sessionId,sendAt:clock()})
    editSeat(notify,id,{state:'busy',hookState:'pending',prompt:next.body})
    return next
  }
  async function advance(id, warnings) {
    const seat = store.seat(id)
    let facts
    try { facts = await terminal.inspect(seat.handle) } catch { facts = null }
    // Include hooks published while inspect() was awaited, before claiming a row.
    warnings.push(...collect())
    let seen
    if(seat.native?.room)try {
      seen=await codexObserve?.(seat,facts)
      // An observation of an open file takes time. Recheck the foreground
      // process/working directory before this can authorize a new paste.
      const latest=await terminal.inspect(seat.handle)
      if(latest?.foreground?.pid!==facts?.foreground?.pid ||
         latest?.foreground?.cwd!==facts?.foreground?.cwd ||
         latest?.foreground?.name!==facts?.foreground?.name)seen=null
      facts=latest
    }catch{seen=null}
    const row = seat.native ? change(notify=>codexClaim(notify,id,facts,seen)) : change(notify => {
      let s = store.seat(id)
      const active = store.active(id)
      if (s.hookState === 'ended') return
      if (facts?.alive === false) {
        store.background.reset(id)
        editSeat(notify, id, { background:[], wakeup:null, hookState:'ended' })
        if (s.fault) return
        store.breakChain(id); closeAsks(notify, id, everyAsk, 'ended')
        if (s.state === 'blocked') {
          if (active) editItem(notify, active, { status:'unknown', reason:'terminal_gone' })
          editSeat(notify, id, { state:'ended', hookState:'ended', promptId:null, subagents:[], background:[], permission:null })
        } else halt(notify, id, 'terminal_gone')
        return
      }
      if (s.wakeup && missed(s.wakeup, clock())) editSeat(notify, id, { wakeup:null })
      if (s.fault) return
      rests.delete(id)
      const live = facts?.alive === true, idle = live && facts.idle === true
      if (s.hookState === 'permission' && live) {
        // A subagent's request is not on the screen while its hook waits, so the screen says nothing of it.
        // While any hook waits, only a question seen to come and go counts: the CLI may draw it late.
        const open = store.openAsks(id), shown = open.filter(a => !a.agentId || !a.waiting)
        const seen = sawPermissionBlock.has(id) && ['idle','done','working'].includes(facts.status)
        if (facts.status === 'blocked') sawPermissionBlock.add(id)
        else if ((seen || (!freshPermission.has(id) && facts.status === 'working' && shown.every(a => a.waiting === null))) &&
            (shown.length || !open.length)) {
          if (open.length) closeAsks(notify, id, a => shown.some(b => b.id === a.id), 'terminal')
          if (!store.openAsks(id).length) editSeat(notify, id, { hookState:'busy', state:'busy', permission:null })
          sawPermissionBlock.delete(id); s = store.seat(id)
        }
      }
      for (const a of store.openAsks(id)) if (a.waiting && clock() - a.askedAt >= ASK_LEAVES_MS) {
        store.updateAsk(a.id, { ...a, waiting:0 }); notify('event', id)
      }
      // The stop key ended the turn but the CLI said nothing of it.
      if (pressed.has(id)) {
        if (!['busy','pending'].includes(s.hookState)) pressed.delete(id)
        else if (idle && clock() - pressed.get(id) >= settleMs) {
          if (!active || active.status === 'sent') {
            if (active && !active.promptId) editItem(notify, active, { promptId:s.promptId ?? 'stopped-' + active.id })
            const promptId = store.active(id)?.promptId ?? s.promptId
            receive(notify, { seat:id, at:clock(), event:{ hook_event_name:'Interrupt', session_id:s.sessionId, prompt_id:promptId, source:'user', reason:'stop' } },
              'stop-' + randomUUID())
            pressed.delete(id); return
          }
          pressed.delete(id)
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
        if (s.hooks && idle && !waiting && active.status === 'sent' && isCommand(active) && !isClear(active) && clock() - active.sendAt >= settleMs) {
          settleCommand(notify, id, active)
          editSeat(notify, id, { hookState:'idle', state:'idle' })
          // Its answer is a screen that takes the keys: the next line would be typed into that.
          if (panels.delete(id)) editSeat(notify, id, { state:'stuck', fault:'panel_open' })
          return
        }
        const unreceipted = s.hooks ? !active.promptId : idle
        if (!waiting && unreceipted && clock() - active.sendAt >= timeout) { halt(notify, id, 'event_timeout'); return }
        editSeat(notify, id, { state:waiting ?? 'busy' }); return
      }
      // "error" is what the backend says of a CLI whose last turn failed, back at its prompt, and also while
      // one is still under way. It counts as rest only where the seat has it from the hooks, or from the
      // person who had it take lines again, that no turn runs.
      const agree = (idle || s.hooks && live && facts.failed === true) && !waiting && (s.hooks ? Boolean(spool) && s.hookState === 'idle' : Number.isSafeInteger(facts.turn))
      const state = waiting ?? (agree ? 'idle' : !live ? 'unknown' :
        s.hooks && s.hookState === 'idle' ? 'idle' : s.hooks && s.hookState === 'unknown' ? 'starting' : facts.idle === false || s.hookState === 'busy' ? 'busy' : 'unknown')
      editSeat(notify, id, { state }); rests.set(id, agree)
      if (!agree) return
      const guard = store.settle(id)
      if (guard && (guard.untilMs === null || clock() < guard.untilMs)) return
      if (guard) store.unhold(id)
      const next = store.next(id)
      if (!next || s.pause || held(next)) return
      if (s.hooks && asking(spool, id)) return
      if (next.origin?.kind === 'room' && next.origin.projectKey) {
        try {
          // No paste while booting or closing. A changed project fails this
          // message once and leaves the CLI and the other seats alone.
          if (roomReady?.(next) !== true) return
        } catch (error) {
          const reason = error?.code === 'groupTurnInactive' ? 'This group request or member is no longer active.'
            : 'roomProjectChanged'
          editItem(notify, next, { status:'failed', reason })
          return
        }
      }
      store.breakChain(id)
      editItem(notify, next, { status:'sending', sessionId:s.sessionId, sendAt:clock() })
      editSeat(notify, id, { state:'busy', ...(s.hooks ? { hookState:'pending' } : {}) })
      return next
    })
    if (!row) return
    // The seat was found at rest just above, whatever word the backend has for it.
    let ack
    typedHere.add(row.id)
    try { ack = await terminal.send(seat.handle, row.body, { turnOver:!seat.native }) }
    catch (err) {
      change(notify => {
        // A dialog opened after paste. Only a person can inspect the draft safely.
        if (err?.kind === 'delivery_interrupted') return halt(notify, id, 'delivery_interrupted')
        const refused = err?.notSent === true
        halt(notify, id, refused ? 'send_refused' : 'send_uncertain', refused ? 'failed' : 'unknown')
        // A proven pre-paste refusal did not consume the last hook-idle receipt.
        if (refused && seat.hooks) editSeat(notify, id, { hookState:'idle' })
      })
      return
    }
    change(notify => {
      // The CLI may have finished with a command before the terminal said it was typed.
      if (store.item(row.id).status !== 'sending') { if (Number.isSafeInteger(ack?.turn)) editItem(notify, row, { turn:ack.turn }); return }
      if (isCommand(row) && ack?.started === false) panels.add(id)
      if (!Number.isSafeInteger(ack?.turn) || ack.turn < 0) { halt(notify, id, 'ambiguous_ack'); return }
      editItem(notify, row, { status:'sent', turn:ack.turn })
    })
  }
  async function round() {
    freshPermission.clear()
    const warnings = collect()
    for (const { id, hooks } of store.seats()) {
      const row = hooks && store.active(id)
      if (row && row.status === 'sent' && row.origin?.kind === 'session' && !row.promptId && !isCommand(row) && !typedHere.has(row.id)) change(notify => halt(notify, id, 'interrupted_send'))
    }
    if (spool) deliver()
    for (const { id } of store.seats()) {
      await advance(id, warnings)
      // Given to be typed at once and not typed after all: from here on it is a card like any other.
      const left = waiting(id).filter(r => !r.origin.held)
      if (left.length) change(notify => { for (const r of left) editItem(notify, r, { origin:{ ...r.origin, held:true } }) })
      look(id)
    }
    if (spool) deliver()
    return { warnings }
  }
  // The seat takes lines again. A line nobody confirmed left it waiting for a report that will not come.
  // The person has looked; whether the CLI is at rest is still for the terminal to say before anything
  // is typed.
  function release(notify, id) {
    const s = store.seat(id)
    if (!s) throw Error('unknown seat')
    const lost = s.fault && s.hookState === 'pending' && !store.active(id)
    if (s.fault) editSeat(notify, id, { state:s.hookState === 'ended' ? 'ended' : 'unknown', fault:null, ...(lost ? { hookState:'idle' } : {}) })
  }
  // A host that went away in the middle of typing left a seat that has stopped, and maybe cards at it.
  change(notify => { for (const { id } of store.seats()) keep(notify, id) })
  return {
    seat:id => store.seat(id),
    // A delayed Enter must see published hooks before the next poll. Other launches may not have a seat yet.
    collectSeatHooks(id) {
      if (!store.seat(id)?.hooks) return false
      const opening = asking(spool, id)
      collect(id)
      return opening || asking(spool, id)
    },
    addSeat(spec) {
      return change(notify => {
        const known = store.seat(spec.id), s = store.addSeat(spec, clock())
        if (!known) notify('seat', s.id)
        return s
      })
    },
    enqueue(seatId, body, options = {}) {
      const native=store.seat(seatId)?.native
      if(native && (!native.room || options.origin?.kind!=='room'))
        throw Object.assign(Error('Codex automatic delivery is available only inside its native room.'),{code:'agent_not_supported'})
      if (typeof body !== 'string' || LINE.test(body)) throw Error('invalid terminal text')
      return change(notify => {
        const existing = typeof options.dedupeKey === 'string' && store.byKey(seatId, options.dedupeKey)
        const row = store.enqueue(seatId, body, options, clock())
        if (!existing && !store.seat(seatId).pause && SETTLED.has(store.seat(seatId).fault)) editSeat(notify, seatId, { state:'unknown', fault:null })
        if (!existing) notify('outbox', seatId, row.id)
        return row
      })
    },
    // Whether a line given now would be typed at the next look, with nothing before it.
    ready(id) {
      const s = store.seat(id)
      return Boolean(s) && !s.pause && !store.active(id) && !store.next(id) && !store.settle(id) && !pressed.has(id) &&
        (s.fault ? SETTLED.has(s.fault) : s.state === 'idle' && rests.get(id) !== false) && (!s.hooks || s.hookState === 'idle')
    },
    // `reason`: why it is taken back. Without queued words left there is nothing to hold back either.
    cancel(id, reason = null) {
      return change(notify => {
        const ok = store.cancel(id, clock())
        if (!ok) return ok
        const { seatId } = store.item(id)
        if (reason) store.updateItem(id, { reason })
        holds.delete(id); notify('outbox', seatId, id)
        if (store.seat(seatId).pause && !waiting(seatId).length) editSeat(notify, seatId, { pause:null })
        return ok
      })
    },
    // Other words for a line that still waits. False once it has been taken to be typed.
    edit(id, body, origin) {
      if (typeof body !== 'string' || !body.trim() || LINE.test(body)) throw Error('invalid terminal text')
      return change(notify => {
        const row = store.item(id)
        if (row?.status !== 'queued') return false
        editItem(notify, row, { body, ...(origin ? { origin } : {}) }); return true
      })
    },
    // Somebody is changing a queued line: it stays here for `ms`, or until `ms` is 0. Gone with the host.
    hold(id, editor, ms) {
      if (store.item(id)?.status !== 'queued') return
      if (!holds.has(id)) holds.set(id, new Map())
      if (ms) holds.get(id).set(editor, clock() + ms)
      else holds.get(id).delete(editor)
    },
    holds: (id, editor = null) => held({ id }) && (editor === null || holds.get(id).has(editor)),
    asks:id => store.openAsks(id), ask:id => store.ask(id),
    // What the person chose on the card. One answer per request: it is over for everybody else, in the
    // terminal too. `ok:false` says why nothing was answered: over, terminal (no hook waits), unfit.
    answer(askId, reply) {
      const done = change(notify => {
        const a = store.ask(askId)
        if (!a || a.state !== 'open') return { ok:false, why:'over' }
        if (!a.waiting) return { ok:false, why:'terminal' }
        const words = replyText(a, reply)
        if (words === null) return { ok:false, why:'unfit' }
        const outcome = { ...reply, at:clock() }
        if (reply.kind === 'dismiss' && mainAsk(a)) pause(notify, a.seatId, 'stopped')
        // Handed back to the terminal: the CLI still waits for the person, only somewhere else.
        store.updateAsk(askId, { waiting:0, state:reply.kind === 'terminal' ? 'open' : 'closed', outcome, reply:words })
        notify('event', a.seatId); refresh(notify, a.seatId)
        if (reply.kind === 'terminal' && a.agentId) sawPermissionBlock.delete(a.seatId)
        return { ok:true }
      })
      if (done.ok) deliver()
      return done
    },
    // The stop button. What waits for the person is refused with the turn; what is running gets the
    // terminal's stop key. What the person had queued by then waits until they say to go on; a line
    // said after the press follows once the CLI is back.
    async stop(id) {
      const s = store.seat(id)
      if (!s) throw Error('unknown seat')
      const asks = store.openAsks(id)
      const refused = asks.filter(a => a.waiting && this.answer(a.id, { kind:'dismiss' }).ok)
      if (refused.some(mainAsk)) return { outcome:'stopped' }
      if (!asks.length && !store.active(id) && !['busy','pending'].includes(store.seat(id).hookState)) return { outcome:'nothing' }
      if (!store.seat(id).promptId && !store.active(id) && refused.length) return { outcome:'stopped' }
      const paused = store.seat(id).pause
      if (!paused) change(notify => pause(notify, id, 'stopped'))
      // Nothing was stopped after all: the queue goes on as before.
      const undo = () => { if (!paused && store.seat(id).pause === 'stopped') change(notify => editSeat(notify, id, { pause:null })) }
      let outcome
      try { ({ outcome } = await terminal.interrupt(s.handle)) }
      catch (e) { undo(); return { outcome:'failed', reason:String(e?.kind ?? e?.message ?? e) } }
      if (outcome === 'stopped' || outcome === 'unknown') pressed.set(id, clock())
      else if (outcome !== 'exited') undo()
      return { outcome }
    },
    // Is the CLI still in its terminal? True, false, or null where that cannot be told. The rounds do not
    // look at a seat that has stopped, so a CLI that ended without a word is found out here, and the seat
    // is then over as if a round had seen its terminal end.
    async holdsCli(id) {
      let holds = null
      try { holds = await seesCli(id) } catch { /* cannot tell */ }
      collect()
      if (holds === false) change(notify => {
        const s = store.seat(id)
        if (s.state === 'ended' || s.hookState === 'ended' || s.fault === 'terminal_gone') return
        closeAsks(notify, id, everyAsk, 'ended'); halt(notify, id, 'terminal_gone')
      })
      return holds
    },
    // Whether the last look at a seat whose cards wait found its terminal without the CLI. Reading it
    // looks at nothing and changes nothing.
    cliLeft:id => looks.get(id)?.left === true,
    // The seat takes lines again and what waits is typed in its turn. `asOf`: what `causes` said when that
    // was asked for; a pause that has come up since is not ended, and the answer is false.
    resume(id, asOf = causes.get(id) ?? 0) {
      if ((causes.get(id) ?? 0) !== asOf) return false
      looks.delete(id)
      return change(notify => { release(notify, id); editSeat(notify, id, { pause:null }); return store.seat(id) })
    },
    causes:id => causes.get(id) ?? 0,
    // The seat takes lines again, and nothing that waits is typed for it: the cards stay, paused, and a
    // room's lines are given back. `goesOn`: the person is about to send what waits, a room's lines too.
    takeAgain(id, { goesOn = false } = {}) {
      change(notify => {
        const s = store.seat(id)
        if (!s) throw Error('unknown seat')
        if (!goesOn) giveBack(notify, id)
        release(notify, id)
      })
    },
    // Nothing more is typed into this terminal: it is over, or another takes its place.
    setAside(id) {
      change(notify => { giveBack(notify, id); pause(notify, id, 'ended') })
    },
    // The cards belong to the conversation, not to the terminal: they go to the seat that has taken it
    // over, and wait there until the person says to go on.
    carry(from, to) {
      const cards = waiting(from)
      if (!cards.length) return
      change(notify => {
        // The CLI runs again at the new seat, so it is not its being gone that they wait for there.
        const was = store.seat(from).pause, why = !was || was === 'ended' ? 'restarted' : was
        for (const row of cards) { store.move(row.id, to, clock()); store.updateItem(row.id, { origin:{ ...row.origin, held:true } }); notify('outbox', to, row.id) }
        editSeat(notify, from, { pause:null }); editSeat(notify, to, { pause:why }); notify('outbox', from)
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
