// Agents in panes: a tab that runs a coding CLI is one seat, and the seat has the tab's id.
// The CLI is the person's own, started as they would start it, plus a settings file whose hooks report,
// and, when it asks for permission, wait for what the person presses on the card. Nothing here answers
// for the person.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { after as wait } from '../after.mjs'
import { RpcError } from '../rpc/host.mjs'
import { createSeatDriver } from '../seat/driver.mjs'
import { attend, writeHookSettings } from '../seat/hooks.mjs'
import { openSeatStore } from '../seat/store.mjs'
import { command } from './cli.mjs'
import { doingAfter } from './doing.mjs'
import { launchOptions } from './options.mjs'
import { observeCodexRoom, verifyCodexRollout } from './codex-room.mjs'
import { openPast } from './past.mjs'
import { runsAfter, runsSince, saidRuns } from './runs.mjs'
import { agentStatus, face } from './status.mjs'
import { stopAfter, stopOf } from './stops.mjs'

// core/terminal/attach.mjs names a terminal "t7@<created>"; the seat's adapter wants the parts and the label.
function seatHandle(handle, label) {
  const m = /^(t[1-9][0-9a-z]*)@([0-9]{1,15})$/.exec(handle)
  if (!m) throw Error('not a terminal handle')
  return { address: m[1], created: Number(m[2]), label }
}

// `dir`: a private folder for the hook files. `db`: the seats' database. `terminal`: core/terminal/herdr.mjs.
// `processes`: what runs on this Mac (core/terminal/running.mjs).
// `find`: () => { agentId: how to start it }, as cli.mjs gives it; it rejects when that cannot be told.
export function openAgents({ dir, db, terminal, find, processes, roomReady, memberEnv, everyMs = 500, beginMs = 60_000, kill = process.kill, clock = Date.now, limits, after = wait, codexHome, codexObserve = observeCodexRoom(codexHome),
  log = text => console.error('murcott agents: ' + text) }) {
  // One settings file and one spool for all: neither names a seat. Which seat an event belongs to comes
  // from the environment of the terminal it was sent from.
  const spool = join(dir, 'spool')
  const hooks = writeHookSettings({ dir: join(dir, 'hooks'), spool })
  const leaveSpool = attend(spool)
  const store = openSeatStore(db), began = join(dir, 'began')
  const past = openPast(join(dir, 'launches.sqlite'), store, id => existsSync(join(began, id + '.over')))
  mkdirSync(began, { recursive: true, mode: 0o700 })
  // The driver has no way to remove a seat, and looks at every seat the store names on every round.
  // So the store it gets names only those that have a tab; the others keep their history.
  const seated = new Set()
  const driver = createSeatDriver({ terminal, spool, processes, clock, limits, roomReady, codexObserve,
    store: { ...store, seats: () => store.seats().filter(s => seated.has(s.id)) } })
  const told = new Map() // by seat: what its CLI said of itself
  const shown = new Map(), launches = new Set(), watches = new Map()
  const pendingTools = new Set() // tool-only changes wait for the end of the round
  const resets = new Set() // seats at a usage limit that ends at a known time
  let verifyEarlier = null
  let checkModels = null
  let moreOf = () => null, comingUp = () => false
  let changed = () => {}, cancel = null, closed = false, said = null, trouble = null

  const search = () => Promise.resolve().then(find).then(found => { trouble = null; return found },
    e => { report(e); trouble = e?.code === 'shell_silent' ? e.message : null; return {} })
  let installed = search()

  function report(error) {
    const text = String(error?.message ?? error)
    if (closed || text === said) return // the same trouble every round is said once
    said = text
    log(text)
  }
  // What a CLI reports before its seat exists would be filed as nobody's, so rounds wait for launches.
  async function round() {
    await Promise.allSettled(launches)
    if (closed) return
    try { for (const w of (await driver.tick()).warnings) report('unreadable hook event ' + w.file) } catch (e) { report(e) }
    // A quiet terminal after a settling delay need not generate another seat event.
    if (!closed && checkModels) try { checkModels() } catch (e) { report(e) }
    for (const id of [...resets]) look(id)
    for (const id of [...pendingTools]) show(id, true)
  }
  function wake() {
    if (closed || cancel || !seated.size) return
    cancel = after(everyMs, async () => { await round(); cancel = null; wake() })
  }
  // What the CLI of a seat has told so far: what it runs, how its last turn failed, and whether it was stopped.
  function heard(id) {
    let { last = 0, runs = {}, turn = {}, doing = null } = told.get(id) ?? {}, events
    do {
      events = store.eventsAfter(id, last, 256)
      for (const e of events) { runs = runsAfter(runs, e); turn = stopAfter(turn, e); doing = doingAfter(doing, e); last = e.id }
    } while (events.length === 256)
    told.set(id, { last, runs, turn, doing })
    const seat = store.seat(id), now = clock()
    if (seat.native) return [null,null,false,false,null]
    // The chat has also read the CLI's own file, which knows more of a failure than the hook. And it kept
    // the one of the seat before this one, for as long as this one has not begun a turn of its own.
    const carried = !turn.failed && turn.on === undefined
    const said = (turn.failed || carried) && moreOf(id), stop = stopOf(seat, said || turn.failed, now, !!said, carried)
    if (stop?.held && stop.kind === 'usage' && stop.resetsAt) resets.add(id); else resets.delete(id)
    const outcome = doing?.ask && driver.ask(doing.ask)?.outcome?.kind
    const current = outcome === 'deny' || outcome === 'dismiss' ? null : doing
    return [saidRuns(runs), stop, turn.stopped, comingUp(id), current]
  }
  function withoutTool(value) {
    const { toolName, toolInput, ...rest } = JSON.parse(value)
    return rest.state === 'working' ? JSON.stringify(rest) : null
  }
  function look(id) { show(id) }
  function show(id, flush = false) {
    if (closed || !shown.has(id)) return
    const now = face(store.seat(id), ...heard(id))
    const before = shown.get(id)
    if (now === before) { pendingTools.delete(id); return }
    if (!flush && now && before) {
      const other = withoutTool(now)
      if (other && other === withoutTool(before)) { pendingTools.add(id); return }
    }
    pendingTools.delete(id)
    shown.set(id, now)
    changed(id)
  }
  // Also after an event that leaves the seat as it was: it may tell of another model or effort.
  driver.subscribe(({ seatId }) => look(seatId))
  function sit(id, handle, native = null) {
    native = native ?? store.seat(id)?.native ?? null
    const seat = driver.addSeat({ id, handle: seatHandle(handle, id), hooks: !native, native })
    seated.add(id)
    shown.set(id, face(seat, ...heard(id)))
    wake()
  }
  // The settings file for one start: the hooks, what the person picked, and for a conversation to be gone
  // on with, a mark that the CLI has begun. One file per combination, the same for every seat.
  function settingsFor(picked, resume) {
    const { fastMode } = picked
    if (fastMode === undefined && !resume) return hooks.settingsPath
    const all = { ...JSON.parse(readFileSync(hooks.settingsPath, 'utf8')), ...picked }
    if (resume) all.hooks.SessionStart = [...all.hooks.SessionStart,
      { hooks: [{ type: 'command', command: '[ -z "$MURCOTT_BEGAN" ] || : > "$MURCOTT_BEGAN"' }] }]
    const file = join(dir, 'hooks', 'start' + (resume ? '-resume' : '') + (fastMode === undefined ? '' : fastMode ? '-fast' : '-standard') + '.json')
    writeFileSync(file + '.tmp', JSON.stringify(all, null, 2) + '\n', { mode: 0o600 })
    renameSync(file + '.tmp', file)
    return file
  }
  // A CLI asked to go on with a conversation may stop at a list to choose from instead. Unless it says it
  // waits for the person (a folder to trust), it is ended after a while, and the line it was started with
  // (cli.mjs) begins a new conversation in the same terminal. No key is pressed for anybody.
  function watch(id) {
    watches.set(id, after(beginMs, async () => {
      watches.delete(id)
      const seat = store.seat(id)
      if (closed || !shown.has(id) || seat.sessionId || seat.fault || seat.state === 'ended') return
      const now = await terminal.inspect(seat.handle).catch(() => null)
      if (closed || !shown.has(id) || store.seat(id).sessionId || now?.alive === false) return
      if (now && now.status !== 'blocked' && Number.isSafeInteger(now.pid) && now.pid > 1 && existsSync(join(began, id + '.try')))
        try { writeFileSync(join(began, id + '.stop'), ''); return void kill(-now.pid, 'SIGTERM') } catch (e) { report(e) }
      watch(id)
    }))
  }
  // The terminal is over. What waited is not typed any more: the person's own cards are kept for the CLI
  // that goes on with their chat. The driver sees the end itself and settles what was under way. Two
  // rounds: the one already running may have looked before the end.
  async function leave(id) {
    shown.delete(id)
    told.delete(id); resets.delete(id); pendingTools.delete(id)
    seated.add(id)
    watches.get(id)?.(); watches.delete(id)
    for (const end of ['', '.try', '.stop']) rmSync(join(began, id + end), { force: true })
    try {
      driver.setAside(id)
      await round(); await round()
    } catch (e) { report(e) }
    seated.delete(id)
  }

  return {
    seats: driver,
    modelResume: {
      target: id => past.of(id)?.id ?? null,
      afterRound(check) { checkModels = check }
    },
    verifyEarlier(check) { verifyEarlier = check },
    // The provider id observed by a live seat, or its pending resume before the first hook.
    heldSessions() {
      const ids = new Map()
      for (const id of shown.keys()) {
        const seat = store.seat(id)
        if (seat && seat.state !== 'ended') {
          const sid = seat.sessionId || past.pending(id)
          if (sid) ids.set(sid.toLowerCase(), id)
        }
      }
      return ids
    },
    installed: async () => Object.keys(await installed),
    refresh: async () => Object.keys(await (installed = search())),
    // `create` starts the terminal with what it is given. The seat exists before anybody hears of the tab.
    // `after`: the seat this one takes over from; the CLI goes on with the conversation of that one.
    // `launch`, `permissionMode`: what the person picked, as options.mjs reads it.
    // `args`, `env`: more arguments and variables from the settings, already checked there (core/settings).
    async launch({ id, agent, prompt, worktree, cwd, after: before = null, earlier = null, launch, permissionMode, requireResume, args: more = [], env: own = {}, codexRoom = false }, create) {
      const how = (await installed)[agent]
      if (!how && trouble) throw new RpcError('agent_lookup_failed', trouble + ' The ' + agent + ' CLI was not started.')
      if (!how) throw new RpcError('agent_not_installed', `Agent ${agent} is not installed on this host.`)
      if (agent === 'codex') {
        if (prompt || more.length || earlier || requireResume)
          throw new RpcError('agent_not_supported','Open Codex from a native room or project terminal.')
        // An explicit Ask pick maps to Codex's native on-request approval.
        // Other unsupported choices cannot silently become CLI defaults.
        launchOptions(agent,{launch,permissionMode:permissionMode==='ask'?undefined:permissionMode})
        const approval = permissionMode==='ask' ? ['--ask-for-approval','on-request'] : []
        const prior = before && store.seat(before)
        if (prior && (!prior.native || prior.native.cwd !== cwd || prior.native.room !== codexRoom))
          throw new RpcError('agent_session_conflict','The previous seat is not this Codex room conversation.')
        // Only a previously observed native rollout from this precise seat can be resumed.
        const expected = prior?.sessionId ?? prior?.native?.expected ?? null
        const resumePath = prior?.transcriptPath ?? prior?.native.resumePath
        const resumeIdentity = prior?.native?.identity ?? null
        if (expected && (!resumePath || !verifyCodexRollout(codexHome,resumePath,cwd,expected,resumeIdentity)))
          throw new RpcError('agent_session_ownership_unknown','Cannot verify the previous Codex conversation.')
        if (expected && store.seats().some(s=>s.id!==before && (s.sessionId===expected || s.native?.expected===expected) && seated.has(s.id)))
          throw new RpcError('agent_session_conflict','That Codex conversation is already open.')
        const native = {cwd,room:codexRoom,launchAt:clock(),expected,identity:resumeIdentity,...(resumePath&&{resumePath}),cursor:0,turn:null,matched:false,reply:null}
        const made = create({argv:command(agent,how,{resume:expected,args:['--cd',cwd,...approval],cwd}),env:own,labels:{murcott_dispatch:id}})
          .then(value=>{sit(id,value.handle,native);return value})
        launches.add(made)
        try{return await made}finally{launches.delete(made)}
      }
      if (agent !== 'claude') throw new RpcError('agent_not_supported','Unknown native room CLI.')
      const text = prompt?.trim(), { args, settings } = launchOptions(agent, { launch, permissionMode })
      if (before && store.seat(before)?.native) throw new RpcError('agent_session_conflict','A Codex conversation cannot be resumed by Claude.')
      const resume = before ? past.of(before) : earlier
      if (requireResume && resume?.id !== requireResume)
        throw new RpcError('invalid_argument', 'The original conversation is no longer available for resume.')
      if (resume?.config && !verifyEarlier) throw new RpcError('agent_session_ownership_unknown', 'Cannot verify ownership of this conversation.')
      const reservation = resume?.config ? await verifyEarlier(worktree, cwd, resume) : null
      try {
        reservation?.check()
        past.launched(id, resume)
        // One that goes on with a conversation does not say its model at first.
        if (resume && before && !requireResume) told.set(id, { last: 0, runs: runsSince((after, n) => store.eventsAfter(before, after, n)).runs })
        // A requested model change must never fall back to a new conversation. Pass --resume
        // directly as data, outside the ordinary resume-or-start-again shell branch and watchdog.
        const direct = requireResume ? ['--resume', requireResume] : []
        const member = memberEnv?.(id, worktree)
        const made = create({
          // After "--" a prompt that begins with a dash is still a prompt.
          argv: command(agent, how, { member: !!member, resume: requireResume ? null : resume?.id, args: [...direct, '--settings', settingsFor(settings, resume), ...args, ...more, ...(text ? ['--', text] : [])] }),
          env: { ...own, ...reservation?.env, ...hooks.env, ...member, MURCOTT_SEAT: id, ...(resume ? { MURCOTT_BEGAN: join(began, id) } : {}) }, labels: { murcott_dispatch: id }
        }).then(made => { sit(id, made.handle); if (resume && !requireResume) watch(id); return made })
        launches.add(made)
        try { return await made } finally { launches.delete(made) }
      } finally { reservation?.release() }
    },
    // Once, when the tabs are known: `open` is [{ id, handle }], and `changed(id)` is called whenever
    // the tab of that seat looks different.
    start({ open, changed: tell }) {
      changed = tell
      for (const { id, handle } of open) try { sit(id, handle) } catch (e) { report(e) }
      for (const s of store.seats()) {
        if (!seated.has(s.id) && !s.fault && s.state !== 'ended') void leave(s.id)
      }
    },
    // `more(id)`: { kind, resetsAt? } where somebody knows more of the failure of that seat's last turn than
    // its hooks told, else null. Whoever gives it calls `look(id)` when it has something new.
    failures(more) { moreOf = more },
    // `is(id)`: the chat of that seat is having its CLI started again to send what waits. As with `failures`,
    // whoever gives it calls `look(id)` when that changes.
    startsAgain(is) { comingUp = is },
    look,
    left(id) { return shown.has(id) ? leave(id) : Promise.resolve() },
    status: (id, pane) => shown.has(id) ? agentStatus(store.seat(id), pane, ...heard(id)) : null,
    close() {
      if (closed) return
      closed = true
      // Requests still waiting are the terminal's from here on.
      leaveSpool()
      cancel?.()
      for (const stop of watches.values()) stop()
      past.close()
      store.close()
    }
  }
}
