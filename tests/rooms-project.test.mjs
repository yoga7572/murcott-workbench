import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './rooms-fixtures/service.mjs'
import { fixture as terminal } from './seat-fixtures/driver.mjs'
import { fakeSeats, post } from './rooms-fixtures/seats.mjs'
import { registerRoomRpc } from '../core/rooms/rpc.mjs'

async function setup(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'room-project-')))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const root = join(dir, "one's project")
  mkdirSync(root)
  const seats = fakeSeats()
  const rows = [{ id: 'rev1', current: true, title: 'UI walk', text: 'Read both views.', task: 'A', kind: 'rule', rev: 1 },
    { id: 'discarded', current: false, text: 'Never include this.' }]
  const places = [{ id:'abc', repoId:'work', root, name:'Project' }]
  const projectSource = { places: () => places, home: dir, rulings(id) { assert.equal(id, 'work'); return rows } }
  const options = { db: join(dir, 'rooms.sqlite'), seats, projectSource }
  const { service: s, create, bots } = fixture(t, options)
  const group = await create(), groupId = group.id
  const view = () => s.project({ groupId, choices: true })
  const { choices: [{ key }] } = await view()
  const set = (p = {}) => s.project({ groupId, key, revision: 1, rulings: false, ...p }, true)
  return { s, view, set, groupId, group, seats, bots, create, dir, root, places, options, rows, key }
}

test('two recipients and a pending delivery share the exact ruling at send time across a restart', async t => {
  const { s, set, group, seats, root, groupId, options, rows } = await setup(t)
  const next = await set({ rulings: true })
  assert.equal(next.revision, 2)
  assert.equal(next.linked.path, root)
  assert.deepEqual(next.members, ['Aster', 'Birch'])
  await assert.rejects(post(s, group, 1, 'stale'), { code: 'groupChangedBeforeSend' })
  seats.waiting.add('2')
  const saved = s.list()[0]
  await post(s, saved, 2, '@Aster @Birch check it')
  assert.equal(seats.attempts.length, 1)
  assert.equal(seats.ensured[0].project.root, root)
  assert.match(seats.attempts[0].body, /Read both views/)
  assert.doesNotMatch(seats.attempts[0].body, /discarded/)
  await s.close()
  rows[0].text = 'Revised today'
  seats.waiting.clear()
  const again = fixture(t, options).service
  await again.ready
  assert.equal(seats.attempts.length, 2)
  assert.equal(seats.attempts[1].body, seats.attempts[0].body)
  assert.equal((await again.project({ groupId })).editable, false)
  await post(again, saved, 3, '@Birch follow-up')
  assert.match(seats.attempts[2].body, /Revised today/)
  assert.doesNotMatch(seats.attempts[2].body, /Read both views/)
  await assert.rejects(again.project({ groupId, key: null, revision: 2, rulings: false }, true), { code:'roomProjectLocked' })
})
test('folder-only needs no ledger and unlinked groups remain isolated', async t => {
  const { s, set, groupId, options, seats, root, create } = await setup(t)
  options.projectSource.rulings = () => assert.fail('must not read rulings')
  await set()
  const g = s.list()[0]
  await post(s, g, 1, 'first')
  assert.ok(seats.attempts[0].body.includes(root))
  assert.doesNotMatch(seats.attempts[0].body, /currentRulings/)
  const other = await create()
  await post(s, other, 2, 'elsewhere')
  assert.equal(seats.ensured[1].project, undefined)
  assert.ok(!seats.attempts[1].body.includes(root))
  await assert.rejects(s.update({ groupId, revision: 2, botIds: ['1','2','3'] }), { code:'roomProjectMembers' })
  const reduced = await s.update({ groupId, revision: 2, botIds: ['1'] })
  assert.equal(reduced.members.length, 1)
  await assert.rejects(s.update({ groupId, revision: 3, botIds: ['1','2'] }), { code:'roomProjectMembers' })
})
test('a room is mutable only until first use, the room queue serializes stale sends and changes', async t => {
  const { s, set, view, seats, groupId, group } = await setup(t)
  const started = set()
  await assert.rejects(post(s, group, 1, 'in flight'), { code:'groupChangedBeforeSend' })
  await started
  await set({ revision:2, key:null })
  assert.equal((await view()).linked, null)
  assert.equal(seats.ensured.length, 0)
  await s.newThread(groupId)
  await assert.rejects(set({ revision:3 }), { code:'roomProjectLocked' })
})
test('replaced, missing and unregistered folders fail before a new message or terminal', async t => {
  const { s, set, groupId, seats, places, root, dir, view } = await setup(t)
  await set()
  const g = s.list()[0]
  await post(s, g, 1, 'ok')
  const guard = seats.ensured[0].project.guard
  renameSync(root, join(dir,'old'))
  mkdirSync(root)
  assert.throws(guard, { code:'roomProjectChanged' })
  assert.equal((await view()).linked.available, false)
  await assert.rejects(post(s, g, 2, 'no'), { code:'roomProjectChanged' })
  places.length = 0
  await assert.rejects(post(s, g, 3, 'no'), { code:'roomProjectChanged' })
  assert.equal(s.read({ groupId }).messages.length, 1)
  assert.equal(seats.attempts.length, 1)
})
test('no implicit sharing of a home directory, root, alias, changed selection or unsupported member', async t => {
  const { places, root, dir, view, set, bots, options } = await setup(t)
  const link = join(dir, 'alias')
  symlinkSync(dir, link)
  for (const path of [dir, '/', link]) places.push({ ...places[0], root:path })
  assert.equal((await view()).choices.length, 1)
  const personal = join(dir, 'person')
  mkdirSync(personal)
  options.projectSource.home = join(link,'person')
  places.push({ ...places[0], root:personal })
  assert.equal((await view()).choices.length, 1)
  bots[0].agent = 'gemini'
  await assert.rejects(set(), { code:'roomProjectMembers' })
  bots[0].agent = 'codex'
  assert.equal((await view()).editable, true)
  assert.equal((await set()).linked.path, root)
  await set({ revision:2, key:null })
  bots[0].agent = 'claude'
  renameSync(root, join(dir,'old'))
  await assert.rejects(set({ revision:3 }), { code:'roomProjectChanged' })
})
test('no forged path, remote sharing, remote sends or invisible truncation of a ruling', async t => {
  const { s, groupId, set, seats, key, rows } = await setup(t)
  const methods = new Map()
  registerRoomRpc({ method: (k, v) => methods.set(k, v) }, s)
  const call = (name, args, kind = 'desktop') => methods.get('bots.groups.' + name)(args, { caller: { kind } })
  const p = { groupId, key, revision:1, rulings:true }
  await assert.rejects(call('setProject', { ...p, root:'/wrong' }), { code:'invalid_params' })
  await assert.rejects(call('project', { groupId, choices:true }, 'paired-device'), { code:'forbidden' })
  await assert.rejects(call('setProject', p, 'paired-device'), { code:'forbidden' })
  await call('setProject', p)
  await assert.rejects(call('send', { groupId, revision:2, text:'no', messageId:'10000000-0000-4000-8000-000000000003' }, 'paired-device'), { code:'forbidden' })
  rows[0].text = '文'.repeat(5000)
  await assert.rejects(post(s, s.list()[0], 1,'no'), { code:'roomRulingsTooLarge' })
  assert.equal(seats.ensured.length, 0)
  assert.equal(s.read({ groupId }).messages.length, 0)
})

test('a live shared terminal in a discussion remains reachable until its owner closes it', async t => {
  const { s, set, seats, groupId } = await setup(t)
  await set()
  const { group, threadId } = await s.newThread(groupId)
  await post(s, group, 1, '@Birch review', { threadId })
  const live = seats.attempts[0].seat
  seats.anyLive = ids => ids.includes(live)
  const drop = () => s.update({ groupId, revision: 2, botIds: ['1'] })
  await assert.rejects(drop(), { code: 'roomProjectActive' })
  await assert.rejects(s.delete(groupId), { code: 'roomProjectActive' })
  assert.equal(s.read({ groupId, threadId }).messages.length, 1)
  assert.deepEqual(seats.cancelled, [])
  seats.anyLive = () => false
  assert.equal((await drop()).members.length, 1)
  await s.delete(groupId)
  assert.deepEqual(s.list(), [])
})

test('a message already queued at a busy terminal cannot cross a directory replacement or device restart', async t => {
  const { s, set, seats, root, dir } = await setup(t)
  await set()
  const g = s.list()[0]
  await post(s, g, 1, 'Private discussion')
  const entry = seats.attempts[0]
  assert.ok(entry.origin.projectKey)
  seats.sessionOf = id => id === 'a' ? entry.seat : null
  let ready = false
  const f = terminal(t, false, {}, row => ready && s.beforePaste(row))
  f.enqueue(entry.body, { origin:entry.origin, dedupeKey:entry.dedupeKey })
  await f.tick()
  assert.equal(f.rows()[0].status, 'queued')
  f.restart()
  assert.equal(s.beforePaste(f.rows()[0]), true)
  assert.throws(() => s.beforePaste({ ...f.rows()[0], seatId:'b' }), {code:'groupTurnInactive'})
  renameSync(root, join(dir,'before'))
  mkdirSync(root)
  ready = true
  await f.tick()
  assert.equal(f.rows()[0].status, 'failed')
  assert.equal(f.rows()[0].reason, 'roomProjectChanged')
  assert.deepEqual(f.sent, [])
  f.enqueue('another message')
  await f.tick()
  assert.deepEqual(f.sent, [{ seat:'a', text:'another message' }])
})
