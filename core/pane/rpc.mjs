import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { createPaneStreams, viewportOK } from './streams.mjs'
import { fault, worktreeId } from './tabs.mjs'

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

// Each registered host owns its connection registry; streamId is never
// used across connections. Unary calls use the public handle + viewer id.
export function registerPaneRpc(host, { tabs, terminals }) {
  const connections = new Set(), authorityGeneration = 'murcott:' + randomUUID()
  let observations = 0
  const method = (name, fn) => host.method(name, (p = {}, ctx) => fn(p, ctx))
  for (const [name, op] of [['list','list'], ['listAll','listAll'], ['createTerminal','createTerminal'], ['activate','activate'],
    ['updatePaneLayout','updatePaneLayout'], ['close','closeTab']]) {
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
    if (work) return { process: {
      // An agent is started by a line in the person's shell (core/agent/cli.mjs) that ends with it. The
      // page takes a shell's name for an agent that is over, so the agent is named instead.
      foregroundProcess: r.agent && fact.foreground?.pid === fact.pid ? r.agent : fact.foreground?.name ?? null,
      hasChildProcesses: work === 'children', childProcessEvidence: work,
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
  // No owner-colour interface in terminals v0. Do not acknowledge an unapplied palette.
  method('terminal.setViewerColors', () => ({ applied: false }))
  const matching = p => [...connections].filter(c => c.has(p.terminal, p.client?.id))
  method('terminal.send', async p => {
    const r = tabs.lookup(p.terminal)
    if ((p.text != null && typeof p.text !== 'string') || (!p.text && p.enter !== true) ||
        (p.inputKind && p.inputKind !== 'driving')) throw fault('unsupported_terminal_input')
    const bytes = Buffer.from((p.text ?? '') + (p.enter === true ? '\r' : ''))
    const [c] = matching(p)
    let accepted = false
    if (c) accepted = await c.write(p.terminal, bytes, p.client?.id)
    else {
      // Fallback when the screen has no active multiplex subscription. Attach
      // without history, drain only this attachment and always release it.
      const io = await terminals.attach(r.handle, { ...(viewportOK(p.viewport) ? p.viewport : { cols:80, rows:24 }), history:false })
      try {
        io.onData(b => io.consumed(b.byteLength))
        await io.write(bytes)
        accepted = true
      } finally { await io.detach() }
    }
    return { send: { handle: p.terminal, accepted, bytesWritten: accepted ? bytes.length : 0 } }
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
    const c = createPaneStreams({ terminals, resolve: handle => tabs.lookup(handle),
      send: { text: e => emit.result(e), binary: b => emit.binary(b) } })
    const off = ctx.onBinary(b => c.receive(b))
    connections.add(c)
    emit.result({ type: 'ready' })
    return () => { connections.delete(c); c.close(); if (typeof off === 'function') off() }
  }))
}
