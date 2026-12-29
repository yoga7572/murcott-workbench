import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { fixture } from './bots-fixtures/catalog.mjs'
import { openItems } from '../core/items/service.mjs'
import { openDoor } from '../core/member/door.mjs'
import { registerMemberItems } from '../core/items/member.mjs'
import { main } from '../core/member/shell.mjs'

async function setup(t) {
  const clean = [], f = fixture({ after: fn => clean.push(fn) }), bots = f.open(), path = join(f.dir, 'items.sqlite'), dir = join(f.dir, 'member')
  const a = bots.create({ name: 'Fig' }), b = bots.create({ name: 'Pear' }), notices = []
  const service = openItems({ path, bots, emit: e => notices.push(e) })
  const caller = seat => seat === 'other' ? { member: b, from: { kind: 'home' } } :
    seat === 'home' || seat === 'room' ? { member: a, from: seat === 'home' ? { kind: 'home' } : { kind: 'group', id: 'room-id' } } : null
  let door, observe = () => {}
  const start = async () => {
    door = openDoor({ dir, caller, after: (ms, fn) => { if (observe() === false) return () => {}; const timer = setTimeout(fn, 5); return () => clearTimeout(timer) } })
    registerMemberItems(door, service)
    await door.start()
  }
  await start()
  t.after(async () => { await door.stop(); service.dispose(); for (const fn of clean) await fn() })
  const env = seat => ({ ...process.env, ...door.envOf(seat), MURCOTT_SEAT: seat })
  const script = async (args, seat = 'home') => {
    const child = spawn(join(dir, 'bin/murcott-shell'), args, { env: env(seat), stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    child.stdout.on('data', b => stdout += b); child.stderr.on('data', b => stderr += b)
    const [code] = await once(child, 'close')
    return { code, stdout: stdout.trimEnd(), stderr: stderr.trimEnd() }
  }
  const call = async (args, seat) => {
    const r = await script([...args, '--json'], seat)
    assert.equal(r.code, 0, JSON.stringify(r)); assert.equal(r.stderr, '')
    const parsed = JSON.parse(r.stdout); assert.equal(parsed.ok, true)
    return parsed.result
  }
  const add = (title, seat) => call(['bot', 'item', 'add', '--title', title], seat)
  const list = (args = [], seat) => call(['bot', 'item', 'list', ...args], seat)
  const show = (ref, args = [], seat) => call(['bot', 'item', 'show', String(ref), ...args], seat)
  const request = (id, seat) => call(['request', 'show', id], seat)
  return { f, a, b, bots, path, dir, notices, service, script, call, add, list, show, request, env,
    async restart() { await door.stop(); await start() }, observe: fn => { observe = fn }, answer: id => join(dir, 'answers', id + '.json') }
}
test('B10 four commands as text and JSON, literal title and status words', async t => {
  const s = await setup(t), title = 'Quotes " and $(literal)\nSecond line'
  const made = await s.call(['bot', 'item', 'add', '--title', title, '--description', 'description', '--done-means', 'done', '--status', 'in-progress'])
  assert.equal(made.item.title, title); assert.equal(made.item.status, 'in_progress')
  const text = await s.script(['bot', 'item', 'add', '--title', title])
  assert.match(text.stdout, /^item 2 · Planned · Quotes " and \$\(literal\) Second line · Home Chat$/)
  const list = await s.list(); assert.deepEqual(list.counts, { planned: 1, in_progress: 1 })
  assert.ok(list.items.every(i => i.title === title))
  assert.match((await s.script(['bot', 'item', 'list'])).stdout, /item 1 · In progress/)
  const shown = await s.show(made.uid)
  assert.equal(shown.events[0].data.status, 'in_progress'); assert.equal(shown.events[0].data.title, title)
  assert.match((await s.script(['bot', 'item', 'show', '1'])).stdout, /Version: 1\ndescription\nDone means: done/)
  assert.equal((await s.request(made.uid)).outcome, 'written')
  assert.match((await s.script(['request', 'show', made.uid])).stdout, /written · item 1/)
  s.service.set(made.uid, { status: 'planned' })
  assert.equal((await s.show(made.number)).events.at(-1).data.from, 'in_progress')
  s.service.close(made.uid, 'done')
  assert.equal((await s.list()).items.length, 1)
  assert.equal((await s.list(['--all'])).items.length, 2)
  assert.equal((await s.list(['--status', 'done'])).items[0].uid, made.uid)
})
test('B11 one member across two seats; home actor and room provenance, no owed mail', async t => {
  const s = await setup(t), home = await s.add('Home'), room = await s.add('Room', 'room')
  assert.equal(home.item.owner.botId, s.a.id); assert.equal(room.item.owner.botId, s.a.id)
  assert.equal(home.item.chat.id, room.item.chat.id)
  for (const seat of ['home', 'room']) assert.deepEqual(new Set((await s.list([], seat)).items.map(i => i.uid)), new Set([home.uid, room.uid]))
  const a = (await s.show(home.uid)).events[0], b = (await s.show(room.uid)).events[0]
  assert.deepEqual(a.actor, b.actor); assert.equal(a.actor.botId, s.a.id); assert.equal(a.actor.chatId, home.item.chat.id)
  assert.equal(a.data.startedIn, undefined); assert.equal(b.data.startedIn, 'group:room-id')
  const db = new DatabaseSync(s.path)
  try { assert.equal(db.prepare("SELECT count(*) AS n FROM item_events WHERE mail='owed'").get().n, 0) }
  finally { db.close() }
})
test('B12 lost second answer, request lookup and explicit retry by uid, not title', async t => {
  const s = await setup(t), first = await s.add('Same'), id = randomUUID(), errors = []
  let lost = 0
  s.observe(() => { if (existsSync(s.answer(id))) { rmSync(s.answer(id)); lost++ } })
  const running = main(['bot', 'item', 'add', '--title', 'Same', '--retry-request', id], {
    env: s.env('room'), timeout: 200, interval: 100, stderr: x => errors.push(x)
  })
  assert.equal(await running, 2); assert.equal(lost, 1); s.observe(() => {})
  assert.match(errors[0], new RegExp(id))
  const found = await s.request(id); assert.equal(found.outcome, 'written'); assert.equal(found.result.uid, id)
  assert.notEqual(found.result.number, first.number)
  const retry = await s.call(['bot', 'item', 'add', '--title', 'Different', '--retry-request', id])
  assert.equal(retry.uid, id); assert.equal(retry.created, false); assert.equal(retry.item.title, 'Same')
  assert.match((await s.script(['bot', 'item', 'add', '--title', 'Another', '--retry-request', id])).stdout, /already added$/)
  assert.deepEqual((await s.list()).items.map(i => i.uid).sort(), [first.uid, id].sort()); assert.equal(s.notices.length, 2)
})
test('B13 restart and absent answer: store supplies recovery', async t => {
  const s = await setup(t), made = await s.add('Durable')
  rmSync(s.answer(made.uid)); await s.restart()
  const r = await s.request(made.uid, 'room'); assert.equal(r.outcome, 'written'); assert.equal(r.result.number, made.number)
})
test('B14 foreign item and answer never disclosed or duplicated', async t => {
  const s = await setup(t), made = await s.add('Private')
  const shown = await s.script(['bot', 'item', 'show', String(made.number), '--json'], 'other')
  assert.equal(shown.code, 1); assert.equal(JSON.parse(shown.stderr).error.message, 'No item 1.')
  const lookup = await s.script(['request', 'show', made.uid, '--json'], 'other')
  assert.equal(lookup.code, 2); assert.deepEqual(JSON.parse(lookup.stdout).result, { id: made.uid, outcome: 'unknown' })
  const retry = await s.script(['bot', 'item', 'add', '--title', 'Steal', '--retry-request', made.uid, '--json'], 'other')
  assert.equal(retry.code, 1); assert.equal(JSON.parse(retry.stderr).error.code, 'not_found')
  assert.equal(s.notices.length, 1); assert.equal((await s.list([], 'other')).items.length, 0); assert.equal((await s.list()).items.length, 1)
})
test('B15 notice only for a successful new write', async t => {
  const s = await setup(t), made = await s.add('Notice')
  assert.equal(s.notices.length, 1); assert.deepEqual(s.notices[0].itemUids[s.a.id], [made.uid])
  await s.list(); await s.show(made.uid); await s.request(made.uid)
  await s.script(['bot', 'item', 'add', '--title', 'x'.repeat(201)])
  assert.equal(s.notices.length, 1)
})
test('B16 unavailable view does not turn an acknowledged write into failure', async t => {
  const s = await setup(t); t.mock.method(s.service, 'views', () => { throw Error('unavailable') })
  const made = await s.add('Written')
  assert.equal(made.number, null); assert.equal(made.item, null); assert.equal(made.created, true); assert.ok(s.service.store().get(made.uid))
  const text = await s.script(['bot', 'item', 'add', '--title', 'Written', '--retry-request', made.uid])
  assert.equal(text.code, 0); assert.equal(text.stdout, 'item ' + made.uid + ' · already added')
  assert.equal(s.service.store().list({ botId: s.a.id, actsForAccounts: null, statuses: ['planned'], limit: 10 }).items.length, 1)
  const s2 = await setup(t), id = randomUUID()
  t.mock.method(s2.service, 'views', () => { throw Error('unavailable') })
  const first = await s2.script(['bot', 'item', 'add', '--title', 'Written', '--retry-request', id])
  assert.equal(first.code, 0); assert.equal(first.stdout, 'item ' + id)
  assert.equal(s2.service.store().list({ botId: s2.a.id, actsForAccounts: null, statuses: ['planned'], limit: 10 }).items.length, 1)
})
test('B17 overlong title refused with bundle words', async t => {
  const s = await setup(t), r = await s.script(['bot', 'item', 'add', '--title', 'x'.repeat(201)])
  assert.equal(r.code, 1); assert.match(r.stderr, /200/)
  assert.throws(() => s.service.add(s.a.id, { title: 'x'.repeat(201) }), e => e.message === r.stderr)
  assert.equal(r.stderr.split('\n').length, 1)
  assert.equal(s.notices.length, 0); assert.equal((await s.list()).items.length, 0)
})
test('B18 unsupported verbs, flags, duplicates, missing values refused before send', async t => {
  const s = await setup(t)
  const cases = [...['set','comment','done','cancel','link','reassign','other'].map(name => [['bot','item',name], name]),
    ...['link','file','ask','for','chat','force','description-file','done-means-file','wat'].map(name => [['bot','item','add','--title','x','--'+name], name]),
    [['bot','item','add','--title','x','--title','y'], 'title'], [['bot','item','add','--title','--status','planned'], 'title'],
    [['bot','item','add','--title'], 'title'], [['bot','item','add'], 'title'], [['item.add'], 'item.add'], [['request.show'], 'request.show'], [['unknown'], 'unknown']]
  for (const [args, name] of cases) {
    const r = await s.script(args)
    assert.equal(r.code, 1, JSON.stringify(args)); assert.match(r.stderr, new RegExp(name)); assert.equal(r.stderr.split('\n').length, 1)
  }
  assert.equal(s.notices.length, 0); assert.deepEqual(readdirSync(join(s.dir, 'requests')), []); assert.deepEqual(readdirSync(join(s.dir, 'answers')), [])
})
test('B19 page of 50, then last; malformed cursor and after refused', async t => {
  const s = await setup(t)
  for (let i = 0; i < 51; i++) s.service.add(s.a.id, { title: 'Item ' + i })
  const page = await s.list(), rest = await s.list(['--cursor', page.nextCursor])
  assert.equal(page.items.length, 50); assert.equal(rest.items.length, 1); assert.equal(rest.nextCursor, undefined)
  assert.equal(new Set([...page.items, ...rest.items].map(i => i.uid)).size, 51)
  const badCursor = await s.script(['bot','item','list','--cursor','bad'])
  assert.equal(badCursor.code, 1); assert.match(badCursor.stderr, /cursor/)
  const badAfter = await s.script(['bot','item','show','1','--after','bad'])
  assert.equal(badAfter.code, 1); assert.match(badAfter.stderr, /after/)
  for (const [command, flag, value] of [['list', '--cursor', '9'.repeat(30) + ':1'], ['show', '--after', 'e' + '9'.repeat(30)]]) {
    assert.equal((await s.script(['bot', 'item', command, ...(command === 'show' ? ['1'] : []), flag, value])).code, 1)
  }
})

test('R2-02 written item and one notice survive an alive but unanswering host', async t => {
  const s = await setup(t), errors = []
  let id
  // Freeze after committing the item and remove its answer before the CLI sees it.
  s.observe(() => {
    if (!s.notices.length) return
    id = s.notices[0].itemUids[s.a.id][0]
    assert.ok(existsSync(s.answer(id)))
    rmSync(s.answer(id))
    return false
  })
  const invoke = async args => {
    errors.length = 0
    const code = await main(args, { env: s.env('home'), timeout: 150, interval: 50,
      stdout: () => assert.fail('unanswered command printed a result'), stderr: x => errors.push(x) })
    assert.equal(errors.length, 1)
    return [code, errors[0]]
  }
  const add = ['bot', 'item', 'add', '--title', 'Committed before the outage']
  const result = await invoke(add)
  assert.ok(id)
  const unknown = `Outcome unknown. Run murcott-shell request show ${id}.`
  assert.deepEqual(result, [2, unknown])
  assert.ok(existsSync(join(s.dir, 'host')), 'the host remains alive')
  assert.deepEqual(await invoke(['request', 'show', id]), [2, `Murcott did not answer. Request ${id} is still unknown.`])
  assert.deepEqual(await invoke(['bot', 'item', 'list']), [1, 'Murcott did not answer.'])
  assert.deepEqual(await invoke([...add, '--retry-request', id]), [2, unknown])
  const rows = s.service.store().list({ botId: s.a.id, actsForAccounts: null, statuses: ['planned'], limit: 10 }).items
  assert.deepEqual(rows.map(row => row.uid), [id])
  assert.equal(s.notices.length, 1)
})
