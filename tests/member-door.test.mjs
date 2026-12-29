import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { openDoor, read, replace } from '../core/member/door.mjs'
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
  const probe = join(s.dir, 'probe')
  writeFileSync(probe, '#!/bin/sh\nprintf "%s" "$PATH"\n', { mode: 0o700 })
  writeFileSync(join(s.dir, '.zshrc'), 'export PATH=/usr/bin:/bin\n')
  for (const how of [probe, { shell: '/bin/zsh' }]) {
    const args = command(probe, how, { args: [], member: true })
    const child = spawn(args[0], args.slice(1), { env: { ...process.env, ZDOTDIR: s.dir, ...s.env('a') }, stdio: ['ignore', 'pipe', 'ignore'] })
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
