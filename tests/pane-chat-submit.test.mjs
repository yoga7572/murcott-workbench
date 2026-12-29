import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { Op, jsonFrame } from '../core/pane/frames.mjs'
import { world } from './agent-fixtures/world.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { mount } from './pane-fixtures/host.mjs'

const guard = { requireAgentStatus: 'sendable' }
const paste = '\x1b[200~question\x1b[201~'
const client = { type: 'desktop', id: 'murcott-desktop' }

const shell = { pid: 10, ppid: 1, pgid: 10, name: '/bin/sh' }
const cli = { pid: 11, ppid: shell.pid, pgid: shell.pgid, name: 'node' }
const opening = { pid: 12, ppid: cli.pid, pgid: cli.pgid, name: '/bin/sh' }

async function chat(t, processes = async () => [shell, cli]) {
  const x = await world(t), terminals = backend(), h = mount(x.tabs, terminals, processes)
  const inspect = terminals.inspect.bind(terminals)
  terminals.inspect = async handle => ({ ...await inspect(handle), pid: shell.pid })
  const { tab } = await x.tabs.createTerminal({ worktree: 'id:r::/w', agent: 'claude' })
  const { terminal, parentTabId: id } = tab
  terminals.handles.set(x.tabs.lookup(terminal).handle, {})
  const send = async (text, options = guard) => (await h.call('terminal.send', { terminal, client, text, ...options })).send
  const typed = () => terminals.attached.flatMap(io => io.writes.map(bytes => bytes.toString()))
  return { x, h, terminals, id, terminal, send, typed }
}

test('a hook shell can exist before its first instruction publishes the marker', async t => {
  let scans = 0, list = [shell, cli]
  const { send, typed, terminal } = await chat(t, async () => { scans++; return list })
  assert.equal((await send(paste)).accepted, true)
  assert.equal(scans, 0)
  for (const name of ['/bin/sh', '/bin/bash', '/tmp/hooks/seat-ask.sh']) {
    list = [shell, cli, { ...opening, name }]
    assert.deepEqual(await send('\r'), { handle: terminal, accepted: false, bytesWritten: 0 }, name)
  }
  assert.equal((await send('\r', {})).accepted, true, 'only the person can still press Enter')
  assert.equal(scans, 3)
  assert.deepEqual(typed(), [paste, '\r'])
  list = [{ ...shell, name: '/bin/bash' }, cli, { ...opening, pgid: opening.pid }]
  assert.equal((await send('\r')).accepted, true, 'another group cannot hold this one')
  assert.deepEqual(typed(), [paste, '\r', '\r'])
})

test('the final Enter rechecks the seat and terminal after scanning processes', async t => {
  let change, status = 'working', pid = shell.pid, foreground = cli, alive = true
  const { x, terminals, id, terminal, send, typed } = await chat(t, async () => {
    await change()
    return [shell, cli]
  })
  terminals.inspect = async () => ({ alive, pid, foreground, status })
  x.hook(id, 'SessionStart')
  assert.equal((await send(paste)).accepted, true)
  change = () => { status = 'blocked' }
  assert.equal((await send('\r')).refusedReason, 'permission')
  status = 'working'
  const marker = join(x.root, 'agent/spool', '.asking-' + id + '.' + process.pid)
  change = () => writeFileSync(marker, '')
  assert.equal((await send('\r')).refusedReason, 'permission')
  rmSync(marker)
  change = () => { alive = false }
  assert.equal((await send('\r')).refusedReason, 'no-agent')
  alive = true
  change = () => { foreground = shell }
  assert.equal((await send('\r')).accepted, false)
  foreground = cli
  change = () => { pid++ }
  assert.equal((await send('\r')).accepted, false)
  pid = shell.pid
  change = () => x.tabs.closeTerminal(terminal)
  assert.equal((await send('\r')).accepted, false)
  assert.deepEqual(typed(), [paste])
})

test('no automatic Enter on a missing process snapshot or a retired CLI', async t => {
  let scans = 0
  const { terminals, send, typed } = await chat(t, async () => ++scans === 1 ? null : [cli])
  assert.equal((await send('\r')).accepted, false)
  assert.equal((await send('\r')).accepted, false)
  terminals.inspect = async () => ({ alive: false })
  assert.equal((await send('\r')).refusedReason, 'no-agent')
  assert.equal(scans, 2)
  assert.deepEqual(typed(), [])
})

test('a live permission hook still reading its input vetoes Enter only in its own seat', async t => {
  const { x, id, send, typed } = await chat(t)
  x.hook(id, 'SessionStart')
  const spool = join(x.root, 'agent/spool')
  writeFileSync(join(spool, '.asking-other.' + process.pid), '')
  writeFileSync(join(spool, '.asking-' + id + '.2147483647'), '')
  assert.equal((await send(paste)).accepted, true)
  const p = spawn(join(x.root, 'agent/hooks/seat-ask.sh'), [], {
    env: { MURCOTT_HOOK_SPOOL:spool, MURCOTT_SEAT:id }, stdio:['pipe','pipe','pipe']
  })
  const closed = once(p, 'close')
  t.after(async () => { if (p.exitCode === null && !p.signalCode) p.kill(); await closed })
  const pending = join(spool, '.asking-' + id + '.' + p.pid)
  for (let i = 0; i < 120 && !existsSync(pending); i++) await wait(20)
  assert.deepEqual(x.spool(), [])
  assert.equal((await send('\r')).refusedReason, 'permission')
  assert.deepEqual(typed(), [paste])
  assert.equal(existsSync(pending), true)
  assert.equal((await send('m', {})).accepted, true)
  p.stdin.end('{}')
  assert.deepEqual(await closed, [0, null])
  assert.equal(existsSync(pending), false)
  assert.equal((await send('\r')).accepted, true)
})

test('the Enter queued behind a resize observes a published question before the next poll', async t => {
  const { x, h, terminals, id, terminal, send, typed } = await chat(t)
  const stream = h.sub('terminal.multiplex', {})
  t.after(() => stream.stop())
  await stream.send(jsonFrame(Op.Subscribe, 0, { terminal, client, streamId: 1 }))
  x.hook(id, 'SessionStart')
  x.hook(id, 'UserPromptSubmit', { prompt_id: 'p', prompt: 'first' })
  await x.round()
  assert.equal((await send(paste)).accepted, true)
  const started = Promise.withResolvers(), release = Promise.withResolvers()
  terminals.attached[0].resize = () => { started.resolve(); return release.promise }
  const resize = stream.send(jsonFrame(Op.Resize, 1, { cols: 90, rows: 30 }))
  await started.promise
  const entering = send('\r')
  x.hook(id, 'PermissionRequest', { prompt_id: 'p', tool_name: 'AskUserQuestion', tool_input: { questions: [] } })
  release.resolve()
  await resize
  const result = await entering
  assert.deepEqual(typed(), [paste])
  assert.deepEqual(result, { handle: terminal, accepted: false, bytesWritten: 0, refusedReason: 'permission' })
  assert.equal(x.agents.seats.asks(id)[0].kind, 'question')
  assert.equal((await send('\r', { requireWriteSettlement: true })).accepted, true)
  assert.deepEqual(typed(), [paste, '\r'])
})

test('a permission arriving during attach prevents Enter without consuming another seat’s hooks', async t => {
  const { x, terminals, id, send, typed } = await chat(t)
  x.hook(id, 'SessionStart')
  assert.equal((await send(paste)).accepted, true)
  const attach = terminals.attach.bind(terminals)
  terminals.attach = async (...args) => {
    const io = await attach(...args)
    x.hook('another-launch', 'SessionStart')
    x.hook(id, 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'example' } })
    return io
  }
  assert.equal((await send('\r')).refusedReason, 'permission')
  assert.deepEqual(typed(), [paste])
  assert.equal(x.spool().length, 1)
  assert.deepEqual(terminals.attached.map(io => io.detaches), [1, 1])
})

test('a current backend block needs no hook, unlike working or an old session’s question', async t => {
  const { x, terminals, id, send, typed } = await chat(t)
  x.hook(id, 'SessionStart')
  x.hook(id, 'PermissionRequest', { session_id: 'old', tool_name: 'Bash' })
  terminals.inspect = async () => ({ alive: true, status: 'working' })
  assert.equal((await send(paste)).accepted, true)
  terminals.inspect = async () => ({ alive: true, status: 'blocked' })
  assert.equal((await send('\r')).refusedReason, 'permission')
  assert.equal((await send('\x15')).accepted, false)
  assert.deepEqual(typed(), [paste])
  terminals.inspect = async () => ({ alive: true, pid: shell.pid, status: 'working' })
  assert.equal((await send('\r')).accepted, true)
  assert.deepEqual(typed(), [paste, '\r'])
})

test('a current permission notification blocks even without a card, an older prompt cannot', async t => {
  const { x, id, send, typed } = await chat(t)
  x.hook(id, 'SessionStart')
  x.hook(id, 'UserPromptSubmit', { prompt_id: 'now', prompt: 'first' })
  x.hook(id, 'Notification', { notification_type: 'permission_prompt', prompt_id: 'before' })
  assert.equal((await send(paste)).accepted, true)
  x.hook(id, 'Notification', { notification_type: 'permission_prompt', prompt_id: 'now' })
  assert.equal((await send('\r')).refusedReason, 'permission')
  assert.deepEqual(x.agents.seats.asks(id), [])
  assert.deepEqual(typed(), [paste])
  x.hook(id, 'Stop', { prompt_id: 'now' })
  assert.equal((await send('\r')).accepted, true)
})

test('replacing a stream during inspection never retargets an in-flight Enter', async t => {
  const { h, terminals, terminal, send, typed } = await chat(t)
  const stream = h.sub('terminal.multiplex', {})
  t.after(() => stream.stop())
  const subscribe = () => stream.send(jsonFrame(Op.Subscribe, 0, { terminal, client, streamId: 1 }))
  await subscribe()
  assert.equal((await send(paste)).accepted, true)
  terminals.inspect = async () => { await subscribe(); return { alive: true, pid: shell.pid, status: 'working' } }
  assert.equal((await send('\r')).accepted, false)
  assert.deepEqual(typed(), [paste])
  assert.equal((await send('manual', {})).accepted, true)
  assert.deepEqual(typed(), [paste, 'manual'])
})

test('a pending Enter cannot land on a retired pane or a shell sharing its tab', async t => {
  const { x, terminals, terminal, send, typed } = await chat(t)
  const { split } = await x.tabs.split({ terminal, direction: 'vertical' })
  terminals.handles.set(x.tabs.lookup(split.handle).handle, {})
  assert.equal((await send('\r', { terminal: split.handle, ...guard })).refusedReason, 'no-agent')
  assert.equal((await send('manual', { terminal: split.handle })).accepted, true)
  const attach = terminals.attach.bind(terminals)
  terminals.attach = async (...args) => {
    const io = await attach(...args)
    await x.tabs.closeTerminal(terminal)
    return io
  }
  assert.equal((await send('\r')).accepted, false)
  assert.deepEqual(typed(), ['manual'])
})
