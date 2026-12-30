import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, execFile } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import net from 'node:net'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { openDoor, read, replace } from '../core/member/door.mjs'
import { SHELL_HERE } from './platform.mjs'
import { main, send } from '../core/member/shell.mjs'
import { memberEnv, memberCaller } from '../core/member/caller.mjs'
import { command } from '../core/agent/cli.mjs'
import { assemble } from '../core/rpc/assemble.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { handTimer, until } from './patience.mjs'
import { world } from './agent-fixtures/world.mjs'
import { fixture } from './bots-fixtures/catalog.mjs'
import { fixture as terminal } from './seat-fixtures/driver.mjs'
import { createRoomSeats } from '../core/rooms/seats.mjs'
import { createRoomService } from '../core/rooms/service.mjs'
import * as lib from '../core/rooms/lib/rooms-lib.generated.mjs'

const scratch = () => mkdtempSync(join(tmpdir(), 'member-test-'))
const remove = dir => rmSync(dir, { force: true, recursive: true })
async function setup(t, clock = Date.now) {
  const dir = scratch(), timer = handTimer(), seen = [], member = { id: 'fig' }
  let door, release
  const make = async () => {
    door = openDoor({ dir, caller: seat => ['a', 'b'].includes(seat) ? { member, from: { kind: 'home' } } : null, after: timer.after, clock })
    door.register('demo.write', { write: true, run: context => { seen.push(context); return { uid: context.id } } })
    await door.start()
  }
  await make()
  t.after(async () => { release?.(); await door.stop(); remove(dir) })
  const env = seat => ({ ...door.envOf(seat), MURCOTT_SEAT: seat })
  const path = (folder, id) => join(dir, folder, id + '.json')
  const put = (id, folder = 'requests', changes = {}) => replace(path(folder, id), JSON.stringify({
    seat: 'a', key: env('a').MURCOTT_MEMBER_KEY, attempt: randomUUID(), deadline: Date.now() + 10000, command: 'demo.write', ...changes
  }))
  const round = async () => { assert.equal(timer.ring(250), 1); await until(() => timer.lengths().length === 1) }
  const options = { env: env('a'), timeout: 100, interval: 5 }
  const run = (id, extra = {}) => send({ id, command: 'demo.write', params: {} }, { ...options, ...extra })
  const cli = (id, stderr, timeout = 100) => main([], { ...options, timeout, parse: () => ({ id, command: 'demo.write' }), stderr })
  const show = async id => {
    const query = randomUUID()
    put(query, 'requests', { command: 'request.show', params: { id } })
    await round()
    return read(path('answers', query)).result
  }
  const hold = () => {
    const waiting = new Promise(r => { release = r })
    door.register('demo.write', { write: true, run: async c => { seen.push(c); await waiting; return 'done' } })
    return release
  }
  return { dir, timer, seen, get door() { return door }, env, path, put, round, restart: make, run, cli, show, hold }
}
test('A1 never taken: exit 1, no late execution', async t => {
  const s = await setup(t), lines = []
  assert.equal(await s.cli(randomUUID(), x => lines.push(x), 20), 1)
  assert.deepEqual(lines, ['Nothing was written.'])
  assert.deepEqual(readdirSync(join(s.dir, 'requests')), [])
  await s.round(); assert.equal(s.seen.length, 0)
})
test('A2 taken without answer: exit 2, one request', async t => {
  const s = await setup(t), id = randomUUID(), lines = [], release = s.hold()
  const run = s.cli(id, x => lines.push(x), 300)
  assert.equal(existsSync(s.path('requests', id)), true)
  s.timer.ring(250)
  await until(() => s.seen.length === 1)
  assert.equal(await run, 2)
  assert.match(lines[0], new RegExp(id)); assert.match(lines[0], /request show/)
  assert.doesNotMatch(lines[0], /failed|Nothing was written/i)
  assert.equal(s.seen.length, 1); assert.deepEqual(readdirSync(join(s.dir, 'requests')), [])
  release(); await until(() => existsSync(s.path('answers', id)))
})
test('A3 error after write is unknown, private error only logged once', async t => {
  const s = await setup(t), id = randomUUID(), lines = []
  t.mock.method(console, 'error', x => lines.push(x))
  s.door.register('demo.write', { write: true, run: c => { s.seen.push(c); throw Error('private\ndetail') } })
  s.put(id); await s.round()
  const answer = read(s.path('answers', id))
  assert.equal(answer.outcome, 'unknown'); assert.equal(lines.length, 1)
  assert.match(lines[0], /private detail/); assert.doesNotMatch(JSON.stringify(answer), /private|detail/)
  assert.equal(s.seen.length, 1)
})
test('A4 absent or dead sign leaves no request', async t => {
  const s = await setup(t)
  await s.door.stop()
  assert.equal((await s.run(randomUUID())).error.code, 'not_running')
  replace(join(s.dir, 'host'), JSON.stringify({ pid: 2147483647, id: randomUUID() }))
  assert.equal((await s.run(randomUUID())).error.code, 'not_running')
  assert.deepEqual(readdirSync(join(s.dir, 'requests')), [])
})
test('A5 stopping removes sign synchronously, drains only current handler', async t => {
  const s = await setup(t), active = randomUUID(), waiting = randomUUID(), release = s.hold()
  s.put(active); s.timer.ring(250); await until(() => s.seen.length === 1)
  s.put(waiting)
  const stopped = s.door.stop()
  assert.equal(s.door.stop(), stopped); assert.equal(existsSync(join(s.dir, 'host')), false)
  assert.equal((await s.run(randomUUID())).error.code, 'not_running')
  let settled = false
  stopped.then(() => { settled = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  release(); await stopped
  assert.equal(read(s.path('answers', active)).result, 'done')
  assert.equal(read(s.path('answers', waiting)).outcome, 'refused'); assert.equal(s.seen.length, 1)
  const gone = await setup(t)
  remove(gone.dir)
  await gone.door.stop()
})
test('A6 startup refuses pending, does not replay taken; expires only old answers', async t => {
  let now = Date.now()
  const s = await setup(t, () => now), waiting = randomUUID(), taken = randomUUID(), fresh = randomUUID(), old = randomUUID()
  await s.door.stop(); s.put(waiting); s.put(taken, 'taken')
  for (const [id, age] of [[fresh, 23], [old, 25]]) {
    replace(s.path('answers', id), JSON.stringify({ member: 'fig', outcome: 'written', result: {} }))
    const at = new Date(now - age * 3600000)
    utimesSync(s.path('answers', id), at, at)
  }
  await s.restart()
  assert.equal(read(s.path('answers', waiting)).outcome, 'refused'); assert.equal(existsSync(s.path('taken', taken)), true)
  assert.equal((await s.show(taken)).outcome, 'unknown'); assert.equal((await s.show(fresh)).outcome, 'written')
  assert.equal(existsSync(s.path('answers', old)), false); assert.equal(s.seen.length, 0)
  now += 3600001; await s.round(); assert.equal(existsSync(s.path('answers', fresh)), false)
})
test('A7 expired request refused before handler', async t => {
  const s = await setup(t), id = randomUUID()
  s.put(id, 'requests', { deadline: Date.now() - 1 }); await s.round()
  assert.equal(read(s.path('answers', id)).outcome, 'refused'); assert.equal(s.seen.length, 0)
  for (const changes of [{ command: 'not.registered' }, { params: 'x'.repeat(1048576) }]) {
    const bad = randomUUID(); s.put(bad, 'requests', changes); await s.round()
    assert.equal(read(s.path('answers', bad)).outcome, 'refused')
  }
  assert.equal(s.seen.length, 0)
})
test('A8 caller key and current seat checked; stable private secret', async t => {
  const s = await setup(t), old = s.env('a'), secret = readFileSync(join(s.dir, 'secret'))
  for (const changes of [{ key: undefined }, { key: '0'.repeat(64) }, { key: s.env('b').MURCOTT_MEMBER_KEY },
    { seat: 'gone', key: s.env('gone').MURCOTT_MEMBER_KEY }]) {
    const id = randomUUID(); s.put(id, 'requests', changes); await s.round()
    assert.match(read(s.path('answers', id)).error.message, /Open the member again/)
  }
  assert.equal(s.seen.length, 0)
  const id = randomUUID(); await s.door.stop(); await s.restart()
  assert.deepEqual(readFileSync(join(s.dir, 'secret')), secret)
  s.put(id, 'requests', { key: old.MURCOTT_MEMBER_KEY }); await s.round()
  assert.equal(read(s.path('answers', id)).outcome, 'written')
  for (const folder of ['', 'requests', 'taken', 'answers', 'bin']) assert.equal(statSync(join(s.dir, folder)).mode & 0o777, 0o700)
  for (const file of ['secret', 'host', 'answers/' + id + '.json']) assert.equal(statSync(join(s.dir, file)).mode & 0o777, 0o600)
  assert.equal(statSync(join(s.dir, 'bin/murcott-shell')).mode & 0o777, 0o700)
  const secretPath = join(s.dir, 'secret')
  writeFileSync(secretPath, 'damaged')
  assert.throws(() => openDoor({ dir: s.dir, caller: () => null }), /Damaged member secret/)
  assert.equal(readFileSync(secretPath, 'utf8'), 'damaged')
  const parallel = join(s.dir, 'parallel')
  const script = 'import { openDoor } from ' + JSON.stringify(new URL('../core/member/door.mjs', import.meta.url).href) +
    '; console.log(openDoor({dir: process.argv[1], caller: () => null}).envOf("seat").MURCOTT_MEMBER_KEY)'
  const keys = await Promise.all(Array.from({ length: 4 }, async () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, parallel], { stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''; child.stdout.on('data', b => text += b)
    assert.equal((await once(child, 'close'))[0], 0)
    return text.trim()
  }))
  assert.equal(new Set(keys).size, 1); assert.equal(keys[0].length, 64)
})
test('A9 a write without find never repeats an id', async t => {
  const s = await setup(t), id = randomUUID()
  s.put(id); await s.round(); s.put(id); await s.round()
  assert.equal(read(s.path('answers', id)).outcome, 'unknown'); assert.equal(s.seen.length, 1)
  const corrupt = randomUUID(); writeFileSync(s.path('answers', corrupt), 'bad')
  s.put(corrupt); await s.round()
  assert.equal(read(s.path('answers', corrupt)).outcome, 'unknown'); assert.equal(s.seen.length, 1)
})
test('C20 launch injects key only in folder worktrees and both launch forms put bin first', async t => {
  const s = await setup(t), x = await world(t, { agents: { memberEnv: memberEnv(s.door) } })
  let n = 0
  for (const [worktree, expected] of [['folder:home', true], ['folder:room', true], ['project', false]]) {
    let spec
    await x.agents.launch({ id: randomUUID(), agent: 'claude', worktree, cwd: x.root }, async input => {
      spec = input; return { handle: 't' + ++n + '@1001' }
    })
    assert.equal('MURCOTT_MEMBER_DOOR' in spec.env, expected); assert.equal('MURCOTT_MEMBER_KEY' in spec.env, expected)
  }
  // Only the direct launch takes a path. The login shell resolves a command name
  // through the member's bin directory, even when the directory contains spaces.
  const name = 'murcott-test-probe'
  const probe = join(s.dir, 'bin', name)
  writeFileSync(probe, '#!/bin/sh\nprintf "%s" "$PATH"\n', { mode: 0o700 })
  // The startup file of either shell takes the folder out of PATH; the launch line must put it back first.
  for (const file of ['.zshrc', '.profile']) writeFileSync(join(s.dir, file), 'export PATH=/usr/bin:/bin\n')
  for (const how of [probe, { shell: SHELL_HERE }]) {
    const args = command(name, how, { args: [], member: true })
    const child = spawn(args[0], args.slice(1), { env: { ...process.env, HOME: s.dir, ZDOTDIR: s.dir, ...s.env('a') }, stdio: ['ignore', 'pipe', 'ignore'] })
    let text = ''; child.stdout.on('data', b => text += b)
    assert.equal((await once(child, 'close'))[0], 0)
    assert.equal(text.split(':')[0], join(s.dir, 'bin'))
  }
})
test('C21 assemble sign goes before stopGit or close waits', async t => {
  const close = DatabaseSync.prototype.close, closed = []
  t.mock.method(DatabaseSync.prototype, 'close', function () {
    const path = this.location()
    if (path?.endsWith('/bot-items.sqlite')) {
      closed.push(path)
      assert.equal(existsSync(join(path, '../member/host')), false)
    }
    return close.call(this)
  })
  for (const method of ['stopGit', 'close']) {
    const dir = scratch(), host = createRpcHost()
    const parts = await assemble(host, { stateDir: dir, env: { ...process.env, MURCOTT_TERMINALS: 'echo' } })
    try {
      const sign = join(dir, 'member/host')
      assert.equal(existsSync(sign), true)
      const stopped = parts[method]()
      assert.equal(existsSync(sign), false)
      const response = await send({ command: 'demo.write' }, { env: { MURCOTT_MEMBER_DOOR: join(dir, 'member'), MURCOTT_SEAT: 'a', MURCOTT_MEMBER_KEY: '0'.repeat(64) } })
      assert.equal(response.error.code, 'not_running'); await stopped
    } finally { if (method === 'stopGit') await parts.close(); remove(dir) }
  }
  assert.equal(closed.length, 2)
})
test('C22 main process removes sign on stdin close', async t => {
  const dir = scratch(), state = join(dir, 'state'); mkdirSync(state)
  const child = spawn(process.execPath, [fileURLToPath(new URL('../core/rpc/main.mjs', import.meta.url)), '--static', dir, '--state', state],
    { env: { ...process.env, MURCOTT_HOST_TOKEN: 'test-token', MURCOTT_TERMINALS: 'echo' }, stdio: ['pipe', 'pipe', 'inherit'] })
  t.after(() => { child.kill(); remove(dir) })
  const [line] = await once(createInterface({ input: child.stdout }), 'line')
  assert.ok(JSON.parse(line).port)
  const sign = join(state, 'member/host'); assert.equal(existsSync(sign), true)
  const exit = once(child, 'exit'); child.stdin.end()
  assert.equal((await exit)[0], 0); assert.equal(existsSync(sign), false)
})
test('C23 real registry and room seats resolve home, room and thread and forget replaced seat', async t => {
  const clean = [], scope = { after: f => clean.unshift(f) }
  t.after(async () => { for (const f of clean) await f() })
  const f = fixture(scope), term = terminal(scope), bots = f.open(), bot = bots.create({ name: 'Fig' })
  let seq = 0
  const seats = createRoomSeats({ db: join(f.dir, 'roomseats.db'), driver: term.d, roster: bots.roster, placeOf: () => 'folder:room',
    clock: Date.now, openSeat: async () => { const id = 'room-' + ++seq; term.add(id); return id } })
  scope.after(() => seats.close())
  const rooms = createRoomService({ lib, db: join(f.dir, 'rooms.db'), roster: bots.roster, homes: bots.homes,
    seats, emit() {}, clock: Date.now, ids: randomUUID })
  await rooms.ready; scope.after(() => rooms.close())
  const group = await rooms.create({ name: 'Room', botIds: [bot.id] })
  bots.chats.of(bot.id); bots.chats.bind(bot.id, 'home')
  const caller = memberCaller(bots, rooms, seats)
  assert.equal(caller('home').member.id, bot.id); assert.deepEqual(caller('home').from, { kind: 'home' })
  const sessionId = group.members[0].sessionId
  const seat = await seats.ensure({ groupId: group.id, sessionId, botId: bot.id })
  assert.equal(caller(seat).member.id, bot.id); assert.deepEqual(caller(seat).from, { kind: 'group', id: group.id })
  const { group: threaded, threadId } = await rooms.newThread(group.id)
  const threadSession = threaded.threads.find(r => r.id === threadId).members[0].sessionId
  const threadSeat = await seats.ensure({ groupId: group.id, sessionId: threadSession, botId: bot.id })
  assert.equal(caller(threadSeat).member.id, bot.id); assert.deepEqual(caller(threadSeat).from, { kind: 'group', id: group.id })
  term.states.get(seat).alive = false; await term.tick()
  const replacement = await seats.ensure({ groupId: group.id, sessionId, botId: bot.id })
  assert.notEqual(replacement, seat); assert.equal(caller(seat), null); assert.equal(caller(replacement).member.id, bot.id)
})

const unknownText = id => `Outcome unknown. Run murcott-shell request show ${id}.`
const unansweredQuery = id => `Murcott did not answer. Request ${id} is still unknown.`
const addArgs = ['bot', 'item', 'add', '--title', 'One']
async function commandResult(s, args, json = false, timeout = 40) {
  const lines = [], out = []
  const code = await main([...args, ...(json ? ['--json'] : [])], {
    env: s.env('a'), timeout, interval: 5, stderr: x => lines.push(x), stdout: x => out.push(x)
  })
  assert.deepEqual(out, [])
  assert.equal(lines.length, 1)
  return [code, json ? JSON.parse(lines[0]) : lines[0]]
}
test('R2-01 alive host that takes nothing distinguishes all four commands and retries', async t => {
  const s = await setup(t), id = randomUUID()
  for (const [args, code, errorCode, message, requestId] of [
    [addArgs, 1, 'not_written', 'Nothing was written.'],
    [[...addArgs, '--retry-request', id], 2, 'unknown', unknownText(id), id],
    [['bot', 'item', 'list'], 1, 'no_answer', 'Murcott did not answer.'],
    [['bot', 'item', 'show', '1'], 1, 'no_answer', 'Murcott did not answer.'],
    [['request', 'show', id], 2, 'unknown', unansweredQuery(id), id]
  ]) {
    assert.deepEqual(await commandResult(s, args), [code, message])
    assert.deepEqual(await commandResult(s, args, true), [code, { ok: false, error: {
      code: errorCode, message, ...(requestId && { requestId })
    } }])
  }
  assert.deepEqual(readdirSync(join(s.dir, 'requests')), [])
  assert.equal(s.seen.length, 0)
})

test('R2-03 late and stopping host refuses according to trace, write, retry and read', async t => {
  const s = await setup(t)
  s.door.register('demo.read', { write: false, run: () => assert.fail('late read ran') })
  for (const stopping of [false, true]) {
    const deadline = Date.now() + (stopping ? 10000 : -10000), query = randomUUID()
    const cases = [
      [{ command: 'demo.write' }, true, 'unknown', unknownText],
      [{ command: 'demo.write' }, false, 'not_written', () => 'Nothing was written.'],
      [{ command: 'demo.read' }, false, 'no_answer', () => 'Murcott did not answer.'],
      [{ command: 'demo.write', retry: true }, false, 'unknown', unknownText],
      [{ command: 'request.show', params: { id: query } }, false, 'unknown', () => unansweredQuery(query)]
    ].map(([req, trace, code, text]) => {
      const id = randomUUID()
      if (trace) s.put(id, 'taken')
      s.put(id, 'requests', { ...req, deadline })
      return { id, code, text: text(id), query: req.command === 'request.show' ? query : id, trace }
    })
    if (stopping) await s.door.stop(); else await s.round()
    for (const { id, code, text, query, trace } of cases) {
      const answer = read(s.path('answers', id))
      assert.equal(answer.outcome, code === 'unknown' ? 'unknown' : 'refused')
      assert.deepEqual(answer.error, { code, message: text, ...(code === 'unknown' && { requestId: query }) })
      assert.equal(answer.trace, trace)
    }
  }
  assert.equal(s.seen.length, 0)
})

// Real assembly and the normal owner-facing RPC launch path. A local Core
// transport fixture is needed here: no real Core/CLI is installed, and the
// isolated cloud disallows Unix listen. Only the fake socket's stat and wire
// are substituted; all state, assembly, launch arguments and request files
// are the real production paths.
async function assembled(t, prepare = () => {}, direct = false) {
  const dir = fs.realpathSync(scratch()), socket = join(dir, 'core.sock'), stateDir = join(dir, 'state')
  const launches = [], terminals = [], logs = []
  let parts, wire, closed = false
  mkdirSync(stateDir)
  prepare(join(stateDir, 'member'))
  writeFileSync(socket, '')
  const stat = fs.lstatSync, connect = net.createConnection
  const metadata = t.mock.method(fs, 'lstatSync', (path, options) => {
    const result = stat(path, options)
    if (path === socket) result.isSocket = () => true
    return result
  })
  syncBuiltinESMExports()
  const transport = t.mock.method(net, 'createConnection', options => {
    if (options.path !== socket) return connect(options)
    const peer = new EventEmitter()
    peer.destroy = () => {}
    peer.write = line => {
      const { id, method, params } = JSON.parse(line)
      let result = {}
      if (method === 'terminal.list') result = { terminals }
      else if (method === 'terminal.run') {
        launches.push(params)
        result = { ...params, address: 't' + launches.length, created_ms: Date.now(), state: 'live' }
        terminals.push(result)
      } else if (method === 'terminal.get') result = terminals.find(row => row.address === params.terminal) ?? {}
      queueMicrotask(() => peer.emit('data', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n')))
    }
    queueMicrotask(() => peer.emit('connect'))
    return peer
  })
  const cleanup = () => {
    transport.mock.restore(); metadata.mock.restore(); syncBuiltinESMExports()
    wire?.onClose(); remove(dir)
  }
  t.after(async () => {
    if (!closed) try { await parts?.close() } finally { cleanup() }
  })
  const bin = join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\nprintf "<%s>\\n" "$@"\n', { mode: 0o700 })
  // The foreign-shell discovery path yields a direct executable instead of an
  // interactive shell; the fixture only reports the PATH as discovery asks.
  if (direct) writeFileSync(join(bin, 'fish'), '#!/bin/sh\nprintf "__murcott_answer__%s__murcott_answer__\\n" "$PATH"\n', { mode: 0o700 })
  const env = { HOME: dir, ZDOTDIR: dir, PATH: bin + ':/usr/bin:/bin', SHELL: direct ? join(bin, 'fish') : SHELL_HERE,
    MURCOTT_TERM: '/bin/false', MURCOTT_CORE_SOCKET: socket, MURCOTT_BOTS_HOME: join(dir, 'bots') }
  const original = console.error
  const log = t.mock.method(console, 'error', (...args) => {
    if (String(args[0]).startsWith('murcott member:')) logs.push(String(args[0]))
    else original(...args)
  })
  const host = createRpcHost()
  parts = await assemble(host, { stateDir, env })
  const frames = []; let seq = 0
  wire = host.connection({ sendText: text => frames.push(JSON.parse(text)) })
  const call = async (method, params) => {
    const id = String(++seq)
    await wire.onText(JSON.stringify({ method, params, id }))
    const response = frames.find(f => f.id === id)
    assert.equal(response?.ok, true, JSON.stringify(response))
    assert.equal(response._meta.source, 'real')
    return response.result
  }
  const member = async () => {
    const { bot } = await call('bots.create', { name: 'Fig', agent: 'claude' })
    await call('bots.chat.open', { botId: bot.id })
    assert.equal(launches.length, 1)
    return { bot, launch: launches[0] }
  }
  return { parts, call, member, dir: join(stateDir, 'member'), stateDir, env, logs, log,
    async close() { try { await parts.close() } finally { closed = true; cleanup() } } }
}
test('R2-04 damaged secret leaves real host and member launch alive without a door', async t => {
  const a = await assembled(t, dir => { mkdirSync(dir); writeFileSync(join(dir, 'secret'), '') })
  const { launch } = await a.member()
  assert.equal(Object.hasOwn(launch.env, 'MURCOTT_MEMBER_DOOR'), false)
  assert.equal(Object.hasOwn(launch.env, 'MURCOTT_MEMBER_KEY'), false)
  assert.equal(existsSync(join(a.dir, 'host')), false)
  assert.deepEqual(readFileSync(join(a.dir, 'secret')), Buffer.alloc(0))
  assert.deepEqual(a.logs, ['murcott member: off, Damaged member secret.'])
  assert.equal(existsSync(join(a.dir, 'bin/murcott-shell')), false)
  assert.equal((await send({ command: 'item.list' }, { env: launch.env })).error.code, 'invalid_caller')
  const fresh = scratch(), write = fs.writeFileSync, link = fs.linkSync, steps = []
  const written = t.mock.method(fs, 'writeFileSync', (path, value, options) => {
    if (path.startsWith(join(fresh, 'secret.'))) steps.push(['write', path, options.flush])
    return write(path, value, options)
  })
  const linked = t.mock.method(fs, 'linkSync', (source, dest) => {
    if (dest === join(fresh, 'secret')) steps.push(['link', source])
    return link(source, dest)
  })
  syncBuiltinESMExports()
  try {
    openDoor({ dir: fresh, caller: () => null })
    assert.equal(steps.length, 2)
    assert.deepEqual(steps, [['write', steps[0][1], true], ['link', steps[0][1]]])
  } finally { written.mock.restore(); linked.mock.restore(); syncBuiltinESMExports(); remove(fresh) }
})
test('R2-05 failure publishing executable at start leaves host alive without a sign', async t => {
  const a = await assembled(t, dir => mkdirSync(join(dir, 'bin/murcott-shell'), { recursive: true }))
  const { launch } = await a.member()
  assert.equal(Object.hasOwn(launch.env, 'MURCOTT_MEMBER_DOOR'), false)
  assert.equal(Object.hasOwn(launch.env, 'MURCOTT_MEMBER_KEY'), false)
  assert.equal(existsSync(join(a.dir, 'host')), false)
  assert.equal(statSync(join(a.dir, 'bin/murcott-shell')).isDirectory(), true)
  assert.equal(a.logs.length, 1); assert.match(a.logs[0], /^murcott member: off, [^\n]+$/)
})
test('R2-06 failed answers directory cannot interrupt door, stopGit or close', async t => {
  const blocked = dir => { remove(join(dir, 'answers')); writeFileSync(join(dir, 'answers'), 'blocked') }
  const s = await setup(t), messages = []
  const standalone = t.mock.method(console, 'error', x => messages.push(x))
  blocked(s.dir); s.put(randomUUID())
  await s.door.stop()
  assert.equal(existsSync(join(s.dir, 'host')), false)
  assert.equal(messages.length, 1); assert.match(messages[0], /^murcott member: [^\n]+$/)
  standalone.mock.restore()
  const handles = [], cleared = [], paths = []
  const set = globalThis.setInterval, clear = globalThis.clearInterval, close = DatabaseSync.prototype.close
  t.mock.method(globalThis, 'setInterval', function (fn, ...args) {
    const handle = set(fn, ...args)
    if (String(fn).includes('recycle.sweep()')) handles.push(handle)
    return handle
  })
  t.mock.method(globalThis, 'clearInterval', function (handle) { cleared.push(handle); clear(handle) })
  t.mock.method(DatabaseSync.prototype, 'close', function () { paths.push(this.location()); return close.call(this) })
  for (const method of ['stopGit', 'close']) {
    const a = await assembled(t)
    assert.deepEqual(await a.call('repo.gitAvailable'), { available: true })
    blocked(a.dir)
    // No await between placing the request and stopping the host.
    replace(join(a.dir, 'requests', randomUUID() + '.json'), JSON.stringify({
      attempt: randomUUID(), command: 'item.add', deadline: Date.now() + 10000
    }))
    const stopping = method === 'close' ? a.close() : a.parts.stopGit()
    assert.equal(existsSync(join(a.dir, 'host')), false)
    await stopping
    assert.equal(a.logs.length, 1); assert.match(a.logs[0], /^murcott member: [^\n]+$/)
    assert.ok(handles.length && cleared.includes(handles.at(-1)), 'tasks sweeper stopped')
    if (method === 'stopGit') {
      assert.deepEqual(await a.call('repo.gitAvailable'), { available: false })
      await a.close()
    }
    for (const name of ['settings.sqlite', 'repo.sqlite', 'bot-items.sqlite'])
      assert.ok(paths.includes(join(a.stateDir, name)), name + ' closed')
  }
})
test('R2-07 assembly injects both member variables of the actual launched seat', async t => {
  const a = await assembled(t), { launch } = await a.member()
  assert.equal(launch.env.MURCOTT_MEMBER_DOOR, a.dir)
  assert.match(launch.env.MURCOTT_MEMBER_KEY, /^[0-9a-f]{64}$/)
  assert.equal(typeof launch.env.MURCOTT_SEAT, 'string')
})
test('R2-08 assembly accepts the actual member seat key and writes its own item', async t => {
  const a = await assembled(t), { bot, launch } = await a.member()
  const result = await send({ command: 'item.add', params: { title: 'From real member' } }, { env: launch.env, timeout: 2000, interval: 10 })
  assert.equal(result.outcome, 'written', JSON.stringify(result))
  assert.equal(result.result.item.owner.botId, bot.id)
  assert.equal(result.result.item.title, 'From real member')
})
test('R2-09 assembled member launch includes the bin-first form', async t => {
  const a = await assembled(t, undefined, true), { launch } = await a.member()
  assert.ok(launch.argv.some(arg => arg.includes('export PATH="$MURCOTT_MEMBER_DOOR/bin:$PATH"')))
})
test('R2-10 actual member launch without a conversation passes no empty or null CLI argument', async t => {
  const a = await assembled(t, undefined, true), { launch } = await a.member()
  // Invoke only the local printf fixture, not a coding CLI, through the assembled shell argv.
  const { stdout } = await promisify(execFile)(launch.argv[0], launch.argv.slice(1), {
    cwd: launch.cwd, env: { ...a.env, ...launch.env }
  })
  const args = stdout.trimEnd().split('\n').filter(line => line.startsWith('<'))
  assert.ok(args.includes('<--settings>'), stdout)
  for (const bad of ['<--resume>', '<null>', '<>']) assert.ok(!args.includes(bad), stdout)
})
test('R2-11 orphan taken request counts as a trace after restart', async t => {
  const s = await setup(t), id = randomUUID()
  await s.door.stop()
  s.put(id, 'taken')
  await s.restart()
  s.put(id); await s.round()
  assert.equal(read(s.path('answers', id)).outcome, 'unknown')
  assert.equal(s.seen.length, 0)
})
test('R2-12 a refused retry cannot forget a trace and duplicate a write', async t => {
  const s = await setup(t), id = randomUUID()
  s.put(id); await s.round()
  s.put(id, 'requests', { retry: true, key: '0'.repeat(64) }); await s.round()
  const refused = read(s.path('answers', id))
  assert.equal(refused.outcome, 'refused')
  assert.equal(refused.error.code, 'invalid_caller')
  s.put(id, 'requests', { retry: true }); await s.round()
  assert.equal(s.seen.length, 1)
  assert.equal(refused.trace, true)
  assert.equal(read(s.path('answers', id)).outcome, 'unknown')
})
test('R2-13 stopping another door and timing out another attempt leave them untouched', async t => {
  const s = await setup(t), sign = join(s.dir, 'host'), owner = readFileSync(sign)
  const second = openDoor({ dir: s.dir, caller: () => null })
  await second.stop()
  assert.deepEqual(readFileSync(sign), owner)
  const id = randomUUID(), running = commandResult(s, [...addArgs, '--retry-request', id], false, 50)
  const path = s.path('requests', id), later = { ...read(path), attempt: randomUUID() }
  replace(path, JSON.stringify(later))
  assert.deepEqual(await running, [2, unknownText(id)])
  assert.deepEqual(read(path), later)
})
