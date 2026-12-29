import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { createPaneStreams, viewportOK } from './streams.mjs'
import { RpcError } from '../rpc/host.mjs'
import { viewerColors } from './colors.mjs'
import { typedCli } from '../terminal/running.mjs'
import { fault, worktreeId } from './tabs.mjs'
import { cannot, registerUnbuiltTerminal } from './unbuilt.mjs'

// Is something running in the terminal besides its own shell? 'children', 'no-children', or null when
// the backend does not say enough. It only sees who holds the keyboard: a job sent to the background
// (`sleep 100 &`) does not show.
function runningWork(agent, fact) {
  if (agent) return 'children' // the terminal lives as long as the agent does
  const front = fact.foreground
  if (!Number.isSafeInteger(fact.pid) || !Number.isSafeInteger(front?.pid)) return null
  if (front.pid !== fact.pid) return 'children'
  // The same process; still the shell it was started as, unless that did `exec` something else.
  const own = fact.argv?.[0], now = front.argv?.[0]
  if (!own || !now) return null
  return basename(own) === basename(now).replace(/^-/, '') ? 'no-children' : 'children'
}

// A permission hook can already be running as sh before its first instruction leaves a marker.
// The launch shell itself stays in the PTY group with Claude. A second shell is inconclusive.
const ASK_SHELLS = new Set(['sh', 'bash', 'seat-ask.sh'])
function noExtraHookShell(pid, list) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  const group = list?.find(p => p.pid === pid)?.pgid
  return Number.isSafeInteger(group) && group > 0 &&
    !list.some(p => p.pgid === group && p.pid !== pid && ASK_SHELLS.has(basename(p.name)))
}

// Everything a program may have left switched on, off again: held-back drawing, keyboard protocols, the
// other screen (the cursor is saved first, or leaving it would move the cursor), mouse and focus reports,
// a hidden or reshaped cursor, colours. What the shell itself switches on at each prompt is left alone.
const GROUND = '\x1b[?2026l\x1b[<99u\x1b[=0u\x1b7\x1b[?1049l\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?1016l' +
  '\x1b[?1005l\x1b[?1015l\x1b[?1004l\x1b[?25h\x1b[0 q\x1b[<99u\x1b[=0u\x1b[>4m\x1b[0m\x1b7'

// Each registered host owns its connection registry; streamId is never
// used across connections. Unary calls use the public handle + viewer id.
// `processes`: every process of this Mac, or null (core/terminal/running.mjs).
export function registerPaneRpc(host, { tabs, terminals, processes, ensure = null, projectTerminal = null, createAgent = null }) {
  const connections = new Set(), authorityGeneration = 'murcott:' + randomUUID()
  let observations = 0
  const method = (name, fn) => host.method(name, (p = {}, ctx) => fn(p, ctx))
  method('session.tabs.createTerminal', p => {
    if (!Object.hasOwn(p, 'projectTerminal')) return tabs.createTerminal(p)
    if (!projectTerminal) throw fault('unsupported_terminal_launch')
    return projectTerminal(p)
  })
  for (const [name, op] of [['list','list'], ['listAll','listAll'], ['activate','activate'],
    ['updatePaneLayout','updatePaneLayout'], ['close','closeTab'], ['closeLifecycle','settleEnded'], ['move','move'],
    ['movePaneToNewTab','movePane'], ['setTabProps','setProps'], ['reopenClosed','reopen']]) {
    method('session.tabs.' + name, p => tabs[op](p))
  }
  method('worktree.activate', ({ worktree }) => {
    const key = worktreeId(worktree)
    return { repoId: key.split('::')[0], worktreeId: key, activated: true, sleepingAgentWake: 'not-applicable' }
  })
  method('terminal.resolvePane', p => tabs.resolvePane(p))
  method('terminal.recoverPane', async p => {
    const result = tabs.resolvePane(p)
    if (!result.terminal || (p.expectedTerminal && p.expectedTerminal !== result.terminal.handle)) throw fault('terminal_handle_stale')
    const record = tabs.lookup(result.terminal.handle)
    if ((await terminals.inspect(record.handle))?.alive !== true) throw fault('no_connected_pty')
    return result
  })
  method('terminal.split', p => tabs.split(p))
  method('terminal.close', p => tabs.closeTerminal(p.terminal))
  method('terminal.inspectProcess', async p => {
    const r = tabs.lookup(p.terminal)
    if (p.expectedIncarnationId && p.expectedIncarnationId !== r.incarnationId) throw fault('terminal_handle_stale')
    const asked = performance.now(), fact = await terminals.inspect(r.handle)
    if (fact?.alive !== true) return { process: { unavailable: true } }
    const evidence = fact.foregroundProcessEvidence
    const work = evidence || fact.hasChildProcesses != null ? null : runningWork(r.agent, fact)
    // A CLI the person typed into a shell may run under another name (`node`). The page asks before it
    // closes one, and not for other programs, so it is named here, and "cannot be told" is said as such.
    const typed = work === 'children' && !r.agent && p.scanChildProcesses && processes ? typedCli(fact, await processes()) : false
    if (work) return { process: {
      // An agent is started by a line in the person's shell (core/agent/cli.mjs) that ends with it. The
      // page takes a shell's name for an agent that is over, so the agent is named instead.
      foregroundProcess: typed || (r.agent && fact.foreground?.pid === fact.pid) ? typed || r.agent : fact.foreground?.name ?? null,
      hasChildProcesses: work === 'children', childProcessEvidence: typed === null ? 'unverifiable' : work,
      // Without this member the page takes the whole answer for an old host's and does not believe it.
      // Its `live` form also wants the process start time and the tty, which the backend does not give,
      // so this says only that much: observed, by whom, when, for which terminal; identity not proven.
      foregroundProcessEvidence: { verdict: 'unverifiable', reason: 'process_identity_unavailable', authorityGeneration,
        observationEpoch: ++observations, capturedAgeMs: Math.ceil(performance.now() - asked), ptyId: p.terminal, ptyIncarnationId: r.incarnationId }
    } }
    return { process: {
      foregroundProcess: typeof fact.foreground === 'string' ? fact.foreground : null,
      hasChildProcesses: fact.hasChildProcesses ?? null,
      // Only forward evidence fenced to this incarnation; do not manufacture
      // OS observations from the tab identity, idle flag or wall clock.
      ...(evidence && evidence.ptyIncarnationId === r.incarnationId
        ? { foregroundProcessEvidence: { ...evidence, ptyId: p.terminal } } : {})
    } }
  })
  // `applied` only when the terminals really have them: the page asks again after a "no".
  method('terminal.setViewerColors', async p => {
    const colors = viewerColors(p)
    return { applied: colors ? await tabs.setColors(colors) : false }
  })
  method('terminal.rename', p => tabs.rename(p.terminal, p.title))
  method('terminal.focus', ({ terminal }) => {
    const r = tabs.lookup(terminal)
    tabs.activate({ worktree: r.worktree, tabId: r.parent, leafId: r.leaf })
    // The tab is chosen; which workspace this window shows is the window's own.
    return { focus: { handle: terminal, tabId: r.parent, worktreeId: r.worktree, navigated: false } }
  })
  // What the page may know about one terminal. `connected` is what the backend says now, not the tab.
  const row = ({ terminal, worktree, parent, leaf, ptyId, incarnationId, title, stray }, alive) => ({ handle: terminal, ptyId,
    incarnationId, ...(stray ? { orphaned: true } : {}), worktreeId: worktree, worktreePath: worktree.slice(worktree.indexOf('::') < 0 ? 0 : worktree.indexOf('::') + 2),
    branch: '', tabId: parent, leafId: leaf, title, connected: alive, writable: alive, lastOutputAt: null, executionHostId: 'local',
    verdict: alive ? 'live' : 'exited' })
  // `strays: true`: also those that no tab leads to. The page's other readers take every row for a tab.
  method('terminal.list', async p => {
    let all = await tabs.inventory(p.worktree ? worktreeId(p.worktree) : null)
    if (p.strays !== true) all = all.filter(t => !t.stray)
    if (Array.isArray(p.handles)) all = all.filter(t => p.handles.includes(t.terminal))
    const alive = new Map((await terminals.list()).map(t => [t.handle, t.alive !== false]))
    const shown = Number.isSafeInteger(p.limit) && p.limit > 0 ? all.slice(0, p.limit) : all
    return { terminals: shown.map(t => ({ ...row(t, alive.get(t.handle) === true), ...(p.strays === true ? { cwd: t.cwd, agent: t.agent } : {}),
      ...(p.includePreview === false ? {} : { preview: '' }) })),
      totalCount: all.length, truncated: shown.length < all.length, hostScope: { hostIds: ['local'], omittedHostIds: [] } }
  })
  method('terminal.show', async p => {
    const r = tabs.lookup(p.terminal), [found] = (await tabs.inventory(r.worktree)).filter(t => t.terminal === p.terminal)
    const alive = (await terminals.inspect(r.handle))?.alive === true
    return { terminal: { ...row(found ?? { ...r, title: null }, alive), preview: '', paneRuntimeId: -1, rendererGraphEpoch: 1 } }
  })
  method('terminal.isRunningAgent', async p => {
    const r = tabs.lookup(p.terminal)
    return { isRunningAgent: !!r.agent && (await terminals.inspect(r.handle))?.alive === true }
  })
  method('terminal.agentStatus', async p => {
    const r = tabs.lookup(p.terminal), running = !!r.agent && (await terminals.inspect(r.handle))?.alive === true
    const state = running ? tabs.agentState(r) : null
    return { agentStatus: { handle: p.terminal, isRunningAgent: running,
      status: { working: 'working', waiting: 'permission', blocked: 'permission', done: 'idle' }[state] ?? null } }
  })
  method('terminal.stop', async p => ({ stopped: await tabs.stopAll(p) }))
  method('terminal.stopExact', async p => {
    // Asked for by putting a workspace to sleep: its text and its agents would have to come back.
    if (p.keepHistory === true) throw cannot('put a terminal to sleep')
    const wanted = new Set(p.expectedPtyIds ?? []), here = (await tabs.inventory(worktreeId(p.worktree))).filter(t => !t.stray)
    const named = here.filter(t => wanted.has(t.ptyId) || wanted.has(t.terminal))
    if (named.length !== wanted.size) throw new RpcError('exact_terminal_stop_mismatch', 'The terminals of this workspace have changed, so none was stopped.')
    for (const t of named) await tabs.closeTerminal(t.terminal)
    return { stopped: named.length, stoppedPtyIds: [...wanted], livePtyIds: [...wanted], postStopVerified: true }
  })
  const idleShell = (r, fact) => runningWork(r.agent, fact) === 'no-children'
  // The page has cleared its own copy. What the backend keeps would come back with the next window.
  method('terminal.clearBuffer', async p => {
    const r = tabs.lookup(p.terminal), fact = await terminals.inspect(r.handle)
    if (fact?.alive !== true) throw fault('no_connected_pty')
    if (!terminals.print) throw cannot('clear the text a terminal keeps')
    // At a prompt everything goes, and the shell is asked to draw its line again (Ctrl-L keeps what was
    // typed). With a program in front only what scrolled away goes: its screen is its own.
    const idle = idleShell(r, fact)
    await terminals.print(r.handle, (idle ? '\x1b[H\x1b[2J' : '') + '\x1b[3J')
    if (idle) await type(r, p.terminal, Buffer.from('\x0c'))
    return { clear: { handle: p.terminal, cleared: true } }
  })
  // A program that died left the terminal in its modes (mouse, focus reports, another screen).
  method('terminal.resetInputModes', async p => {
    const r = tabs.lookup(p.terminal)
    if (!terminals.print) throw cannot('reset the modes of a terminal')
    await terminals.print(r.handle, GROUND)
    return { reset: { handle: p.terminal, reset: true } }
  })
  registerUnbuiltTerminal(method, ensure, createAgent)
  async function type(r, terminal, bytes, client, viewport, guard) {
    const c = [...connections].find(c => c.has(terminal, client))
    if (c) return c.write(terminal, bytes, client, guard)
    // Fallback when the screen has no active multiplex subscription. Attach
    // without history, drain only this attachment and always release it.
    const io = await terminals.attach(r.handle, { ...(viewportOK(viewport) ? viewport : { cols:80, rows:24 }), history:false })
    try {
      io.onData(b => io.consumed(b.byteLength))
      const write = async () => { await io.write(bytes); return true }
      return await (guard ? guard(r, write) : write())
    } finally { await io.detach() }
  }
  const matching = p => [...connections].filter(c => c.has(p.terminal, p.client?.id))
  method('terminal.send', async p => {
    const r = tabs.lookup(p.terminal)
    if ((p.text != null && typeof p.text !== 'string') || (!p.text && p.enter !== true) ||
        (p.inputKind && p.inputKind !== 'driving')) throw fault('unsupported_terminal_input')
    const bytes = Buffer.from((p.text ?? '') + (p.enter === true ? '\r' : ''))
    // A delayed chat submission may have become an answer while waiting for attach or the stream queue.
    let refusedReason
    const guard = async (attached, write) => {
      const same = pane => pane.terminal === r.terminal && pane.handle === r.handle &&
        pane.ptyId === r.ptyId && pane.incarnationId === r.incarnationId && pane.worktree === r.worktree &&
        pane.parent === r.parent && pane.leaf === r.leaf && pane.agent === r.agent
      const ready = live => {
        if (live?.alive !== true || !same(tabs.lookup(p.terminal))) {
          if (live?.alive === false) refusedReason = 'no-agent'
          return false
        }
        const state = tabs.agentState(r, { refresh: true })
        if (state === 'waiting' || state === 'blocked' || live.status === 'blocked') {
          refusedReason = 'permission'
          return false
        }
        return true
      }
      try {
        if (!r.agent || !same(attached)) { refusedReason = 'no-agent'; return false }
        const live = await terminals.inspect(r.handle)
        if (!ready(live)) return false
        if (r.agent === 'claude' && bytes.length === 1 && bytes[0] === 13) {
          const list = await processes?.()
          // A hook, a blocked terminal or a replacement may have arrived during the scan.
          const current = await terminals.inspect(r.handle)
          if (!ready(current) || current.pid !== live.pid || current.foreground?.pid !== live.foreground?.pid ||
              !noExtraHookShell(current.pid, list)) return false
        }
      } catch { return false } // A retired pane or failed check cannot authorize input or close a live stream.
      return write()
    }
    const accepted = await type(r, p.terminal, bytes, p.client?.id, p.viewport, p.requireAgentStatus === 'sendable' ? guard : null)
    return { send: { handle: p.terminal, accepted, bytesWritten: accepted ? bytes.length : 0, ...(refusedReason ? { refusedReason } : {}) } }
  })
  method('terminal.updateViewport', async p => {
    tabs.lookup(p.terminal)
    if (!viewportOK(p.viewport)) throw fault('invalid_viewport')
    const [owner] = matching(p)
    const updated = owner ? await owner.updateViewport(p.terminal, p.viewport, p.client?.id) : false
    return { updated, applied: updated }
  })
  function scoped(ctx, setup) {
    if (ctx.signal?.aborted) return () => {}
    const teardown = setup()
    let done = false
    const stop = () => {
      if (done) return
      done = true
      ctx.signal?.removeEventListener('abort', stop)
      teardown()
    }
    ctx.signal?.addEventListener('abort', stop, { once:true })
    if (ctx.signal?.aborted) stop()
    return stop
  }
  host.stream('session.tabs.subscribe', (p, ctx, emit) => scoped(ctx, () => tabs.subscribe(p, e => emit.result(e))))
  host.stream('session.tabs.subscribeAll', (_p, ctx, emit) => scoped(ctx, () => tabs.subscribeAll(e => emit.result(e))))
  host.stream('terminal.multiplex', (_p, ctx, emit) => scoped(ctx, () => {
    const c = createPaneStreams({ terminals, folderAsks: tabs.folderAsks, resolve: handle => tabs.lookup(handle),
      projectExited: tabs.projectExited,
      send: { text: e => emit.result(e), binary: b => emit.binary(b) } })
    const off = ctx.onBinary(b => c.receive(b))
    connections.add(c)
    emit.result({ type: 'ready' })
    return () => { connections.delete(c); c.close(); if (typeof off === 'function') off() }
  }))
}
