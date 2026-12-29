import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fixture } from './bots-fixtures/catalog.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'
import { openItems } from '../core/items/service.mjs'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { assemble } from '../core/rpc/assemble.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { items } from '../core/items/lib/items-lib.generated.mjs'

async function setup(t) {
  const wire = ownerWire(), f = fixture(t, { emit: wire.emit }), bots = f.open()
  t.after(wire.close)
  const path = join(f.dir, 'bot-items.sqlite'), at = 1_700_000_000_000, notices = []
  let now = at, onEmit = null
  const service = openItems({ path, bots, clock: () => now, emit: event => {
    notices.push(event)
    onEmit?.(event)
    wire.emit(event)
  } })
  t.after(() => service.dispose())
  registerBotsRpc(wire.host, bots, { items: service })
  await wire.subscribe()
  const { bot } = await wire.ok('bots.create', { name: 'Fig' }), botId = bot.id
  const store = service.store()
  const ok = (name, params = {}) => wire.ok('bots.items.owner.' + name, { botId, ...params })
  const add = (title = 'Item', options = {}) => service.add(botId, { title, ...options })
  const ask = (title = 'Ask', options = {}) => {
    const row = add(title, options)
    service.set(row.uid, { status: 'needs_you', comment: 'Choose' })
    return store.get(row.uid)
  }
  const snoozeParams = row => ({ item: row.uid, othersLastEventId: items.botItemEventId(row.lastEventId) })
  return { wire, bots, botId, service, store, path, at, ok, add, ask, notices, snoozeParams,
    move: ms => { now += ms }, onEmit: fn => { onEmit = fn } }
}
const countKeys = ['needsYou', 'needsYouAt', 'needsYouOthersLast', 'needsYouStaleInMs']
function scope(s, event, uids) {
  assert.equal(event.type, 'botsChanged')
  assert.deepEqual(event.botIds, [s.botId])
  assert.deepEqual(event.kinds, ['items'])
  assert.deepEqual(event.itemUids, { [s.botId]: uids })
}
function oneError(log) {
  assert.equal(log.mock.callCount(), 1)
  assert.equal(log.mock.calls[0].arguments.length, 1)
  assert.match(log.mock.calls[0].arguments[0], /^murcott items: /)
  log.mock.resetCalls()
}

test('1 bots.list preserves every bot and the seen mark on either count fault', async t => {
  const s = await setup(t), row = s.ask(), other = s.bots.create({ name: 'Pear' })
  await s.ok('opened')
  const seen = s.bots.itemsSeen.of(s.botId)
  assert.ok(seen > 0)
  await s.ok('snooze', { items: [s.snoozeParams(row)], until: s.at + 1000 })
  const before = await s.wire.ok('bots.list')
  for (const key of countKeys) assert.ok(Object.hasOwn(before, key), key)
  assert.deepEqual(new Set(before.bots.map(bot => bot.id)), new Set([s.botId, other.id]))
  assert.equal(before.bots.find(bot => bot.id === s.botId).itemsSeen, seen)
  const log = t.mock.method(console, 'error', () => {})
  const check = async () => {
    const listed = await s.wire.ok('bots.list')
    assert.deepEqual(listed.bots, before.bots)
    for (const key of countKeys) assert.equal(Object.hasOwn(listed, key), false, key)
    oneError(log)
  }
  s.store.needsYou = () => { throw new Error('count') }
  try { await check() } finally { delete s.store.needsYou }
  assert.deepEqual(await s.wire.ok('bots.list'), before)
  const rename = (from, to) => {
    const db = new DatabaseSync(s.path)
    try { db.exec('ALTER TABLE ' + from + ' RENAME TO ' + to) } finally { db.close() }
  }
  rename('items', 'items_away')
  try { await check() } finally { rename('items_away', 'items') }
  assert.deepEqual(await s.wire.ok('bots.list'), before)
  assert.equal(log.mock.callCount(), 0)
})

test('2 every committed write survives count failure and emits its scoped notice', async t => {
  const s = await setup(t), log = t.mock.method(console, 'error', () => {})
  s.store.needsYou = () => { throw new Error('count') }
  const check = async (action, uid, method, write) => {
    const start = s.notices.length
    let outcome
    const original = s.store[write]
    s.store[write] = function (...args) {
      outcome = original.apply(this, args)
      return outcome
    }
    let result
    try { result = await action() } finally { delete s.store[write] }
    if (method) {
      assert.equal(result.items[0].eventId, items.botItemEventId(outcome.items[0].eventId))
    } else assert.deepEqual(result, outcome)
    const actual = method ? result.items[0].uid : result.uid
    assert.ok(actual)
    if (uid) assert.equal(actual, uid)
    assert.ok(s.store.get(actual))
    assert.equal(s.notices.length, start + 1)
    scope(s, s.notices.at(-1), [actual])
    assert.equal(Object.hasOwn(s.notices.at(-1), 'needsYou'), false)
    if (method) assert.deepEqual(s.wire.notices(), [s.notices.at(-1)])
    oneError(log)
    return result
  }
  try {
    const made = await check(() => s.add('Only once'), undefined, false, 'add')
    assert.equal(s.store.list({ botId: s.botId, statuses: items.BOT_ITEM_STATUSES, limit: 100 }).items
      .filter(row => row.title === 'Only once').length, 1)
    await check(() => s.service.set(made.uid, { status: 'needs_you', comment: 'Choose' }), made.uid, false, 'set')
    assert.equal(s.store.get(made.uid).status, 'needs_you')
    await check(() => s.service.comment(made.uid, 'More'), made.uid, false, 'comment')
    const row = s.store.get(made.uid)
    await check(() => s.ok('snooze', { items: [s.snoozeParams(row)], until: s.at + 1000 }), made.uid, true, 'ownerSnooze')
    assert.equal(s.store.get(made.uid).snoozedUntil, s.at + 1000)
    await check(() => s.ok('status', { items: [made.uid], status: 'working' }), made.uid, true, 'ownerStatus')
    assert.equal(s.store.get(made.uid).status, 'working')
    await check(() => s.service.close(made.uid, 'done'), made.uid, false, 'close')
    assert.equal(s.store.get(made.uid).status, 'done')
    const open = await check(() => s.add('To be forgotten'), undefined, false, 'add')
    const start = s.notices.length
    assert.deepEqual(await s.wire.ok('bots.delete', { botId: s.botId }), { deleted: true })
    assert.equal(s.store.get(open.uid).status, 'canceled')
    assert.equal(s.notices.length, start + 1)
    scope(s, s.notices.at(-1), [open.uid])
    assert.equal(Object.hasOwn(s.notices.at(-1), 'needsYou'), false)
    oneError(log)
  } finally { delete s.store.needsYou }
})


test('2 bot writes use their known owner and uid rather than a post-write read', async t => {
  const s = await setup(t)
  const run = (method, action, uid) => {
    const start = s.notices.length, original = s.store[method]
    let made
    s.store[method] = function (...args) {
      made = original.apply(this, args)
      this.get = () => { throw new Error('read after write') }
      return made
    }
    let result
    try { result = action() } finally { delete s.store.get; delete s.store[method] }
    assert.deepEqual(result, made)
    if (uid) assert.equal(result.uid, uid)
    assert.equal(s.notices.length, start + 1)
    scope(s, s.notices.at(-1), [result.uid])
    assert.ok(s.store.get(result.uid))
    return result
  }
  const row = run('add', () => s.add())
  run('set', () => s.service.set(row.uid, { status: 'working' }), row.uid)
  run('comment', () => s.service.comment(row.uid, 'More'), row.uid)
  run('close', () => s.service.close(row.uid, 'done'), row.uid)
})

test('3 emit failure cannot fail a stored write; refused write emits nothing', async t => {
  const s = await setup(t), log = t.mock.method(console, 'error', () => {})
  s.onEmit(() => { throw new Error('emit') })
  const result = s.add('One')
  assert.ok(result.uid)
  assert.equal(s.store.get(result.uid).title, 'One')
  assert.equal(s.store.list({ botId: s.botId, statuses: items.BOT_ITEM_STATUSES, limit: 100 }).items.length, 1)
  assert.equal(s.notices.length, 1)
  oneError(log)
  assert.throws(() => s.add(''), { code: 'invalid_argument' })
  assert.equal(s.notices.length, 1)
  assert.equal(log.mock.callCount(), 0)
})

test('4 bot deletion survives failed forgetBot', async t => {
  const s = await setup(t), log = t.mock.method(console, 'error', () => {})
  s.store.forgetBot = () => { throw new Error('forget') }
  try {
    assert.deepEqual(await s.wire.ok('bots.delete', { botId: s.botId }), { deleted: true })
    assert.deepEqual((await s.wire.ok('bots.list')).bots, [])
    oneError(log)
  } finally { delete s.store.forgetBot }
})

test('5 snooze emits once after write, with the next return time', async t => {
  const s = await setup(t), row = s.ask()
  assert.equal(s.service.needsYou().counts[s.botId], 1)
  let seenAtEmission
  s.onEmit(() => { seenAtEmission = s.store.get(row.uid).snoozedUntil })
  const start = s.notices.length
  await s.ok('snooze', { items: [s.snoozeParams(row)], until: s.at + 1000 })
  assert.equal(s.notices.length, start + 1)
  const notice = s.notices.at(-1)
  scope(s, notice, [row.uid])
  assert.equal(seenAtEmission, s.at + 1000)
  assert.equal(Object.hasOwn(notice.needsYou.counts, s.botId), false)
  assert.equal(notice.needsYou.staleInMs, 1000)
})

test('6 status of exactly 100 names all items in one notice', async t => {
  const s = await setup(t), uids = Array.from({ length: 100 }, (_, i) => s.add('Item ' + i).uid)
  const start = s.notices.length
  await s.ok('status', { items: uids, status: 'done' })
  assert.equal(s.notices.length, start + 1)
  const notice = s.notices.at(-1)
  assert.deepEqual(notice.botIds, [s.botId])
  assert.deepEqual(notice.kinds, ['items'])
  assert.equal(notice.itemUids[s.botId].length, 100)
  assert.deepEqual(new Set(notice.itemUids[s.botId]), new Set(uids))
})

test('7 named list counts the entire bot', async t => {
  const s = await setup(t), row = s.add('First')
  s.add('Second'); s.ask()
  const result = await s.ok('list', { uids: [row.uid] })
  assert.deepEqual(result.items.map(item => item.uid), [row.uid])
  assert.deepEqual(result.counts, { planned: 2, needs_you: 1 })
})

test('8 newest show refuses an invalid before cursor', async t => {
  const s = await setup(t), row = s.add()
  const result = await s.wire.send('bots.items.owner.show', { botId: s.botId, item: row.uid, newest: true, before: 'bad' })
  assert.equal(result.ok, false)
  assert.equal(result.error.code, 'invalid_argument')
  assert.equal(result.error.message, 'after and before take an event id such as e41.')
})

test('9 foreign show and snooze are refused; mixed snooze is atomic', async t => {
  const s = await setup(t), local = s.ask(), other = s.bots.create({ name: 'Pear' })
  const made = s.service.add(other.id, { title: 'Foreign' })
  s.service.set(made.uid, { status: 'needs_you', comment: 'Choose' })
  const foreign = s.store.get(made.uid), start = s.notices.length
  for (const [method, params] of [
    ['show', { item: foreign.uid }],
    ['snooze', { items: [s.snoozeParams(foreign)], until: s.at + 1000 }],
    ['snooze', { items: [s.snoozeParams(local), s.snoozeParams(foreign)], until: s.at + 1000 }]
  ]) {
    const result = await s.wire.send('bots.items.owner.' + method, { botId: s.botId, ...params })
    assert.equal(result.ok, false)
    assert.equal(result.error.code, 'not_found')
    assert.equal(result.error.message, 'No item ' + foreign.number + '.')
    assert.deepEqual(s.store.get(local.uid), local)
    assert.deepEqual(s.store.get(foreign.uid), foreign)
    assert.deepEqual(s.wire.notices(), [])
    assert.equal(s.notices.length, start)
  }
})

test('10 all 205 open items are unique and ordered by latest activity', async t => {
  const s = await setup(t), uids = []
  for (let i = 0; i < 205; i++) { s.move(1); uids.push(s.add('Item ' + i).uid) }
  s.move(1); s.service.comment(uids[0], 'Latest')
  const result = await s.ok('list')
  assert.deepEqual(result.items.map(item => item.uid), [uids[0], ...uids.slice(1).reverse()])
  assert.equal(new Set(result.items.map(item => item.uid)).size, 205)
  assert.deepEqual(result.counts, { planned: 205 })
})

test('11 all three list shapes retain the opened event mark', async t => {
  const s = await setup(t), row = s.ask()
  const { seenEventId } = await s.ok('opened')
  assert.notEqual(seenEventId, 'e0')
  assert.equal(seenEventId, items.botItemEventId(row.lastEventId))
  for (const params of [{}, { uids: [row.uid] }, { needsYouOnly: true }])
    assert.equal((await s.ok('list', params)).seenEventId, seenEventId)
})

test('12 needs-you-only read omits links, ordinary read retains them', async t => {
  const s = await setup(t), row = s.ask('Linked', { links: [{ kind: 'file', ref: 'note.txt' }] })
  const short = (await s.ok('list', { needsYouOnly: true })).items
  const full = (await s.ok('list')).items
  assert.equal(short[0].uid, row.uid); assert.equal(full[0].uid, row.uid)
  assert.deepEqual(short[0].links, [])
  assert.equal(full[0].links.length, 1)
  assert.equal(full[0].links[0].kind, 'file')
  assert.equal(full[0].links[0].ref, 'note.txt')
})

test('13 canceled status saves the reason as close note and event note', async t => {
  const s = await setup(t), row = s.add()
  await s.ok('status', { items: [row.uid], status: 'canceled', reason: 'No longer needed' })
  const result = await s.ok('show', { item: row.uid })
  assert.equal(result.item.closeNote, 'No longer needed')
  assert.equal(result.events.at(-1).kind, 'status')
  assert.equal(result.events.at(-1).data.note, 'No longer needed')
})

test('14 owner cancellation advances only lastEventId, with owner actor', async t => {
  const s = await setup(t), row = s.add()
  const before = (await s.ok('show', { item: row.uid })).item
  const changed = await s.ok('status', { items: [row.uid], status: 'canceled', reason: 'No longer needed' })
  const result = await s.ok('show', { item: row.uid })
  assert.equal(result.events.at(-1).kind, 'status')
  assert.deepEqual(result.events.at(-1).actor, { kind: 'owner' })
  assert.equal(result.item.othersLastEventId, before.othersLastEventId)
  assert.notEqual(result.item.lastEventId, before.lastEventId)
  assert.equal(result.item.lastEventId, changed.items[0].eventId)
})

test('15 bots.list snoozed count has return time, absent when not snoozed', async t => {
  const s = await setup(t), row = s.ask()
  const first = await s.wire.ok('bots.list')
  assert.equal(first.needsYou[s.botId], 1)
  assert.equal(Object.hasOwn(first, 'needsYouStaleInMs'), false)
  await s.ok('snooze', { items: [s.snoozeParams(row)], until: s.at + 1000 })
  s.move(400)
  const result = await s.wire.ok('bots.list')
  assert.equal(Object.hasOwn(result.needsYou, s.botId), false)
  assert.equal(result.needsYouStaleInMs, 600)
})

test('16 deleting a bot emits one items notice naming only its open items', async t => {
  const s = await setup(t), a = s.add(), b = s.ask(), c = s.add('Closed')
  s.service.close(c.uid, 'done')
  const start = s.notices.length
  assert.deepEqual(await s.wire.ok('bots.delete', { botId: s.botId }), { deleted: true })
  const notices = s.wire.notices().filter(event => event.kinds?.includes('items'))
  assert.equal(notices.length, 1)
  assert.equal(s.notices.length, start + 1)
  const notice = notices[0]
  assert.deepEqual(notice.botIds, [s.botId]); assert.deepEqual(notice.kinds, ['items'])
  assert.equal(notice.itemUids[s.botId].length, 2)
  assert.deepEqual(new Set(notice.itemUids[s.botId]), new Set([a.uid, b.uid]))
  assert.equal(Object.hasOwn(notice.needsYou.counts, s.botId), false)
})

test('17 assembled host closes the items SQLite WAL and SHM', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'items-guard-host-')), stateDir = join(dir, 'state')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(stateDir)
  const host = createRpcHost(), assembled = await assemble(host, { stateDir, env: { HOME: dir, MURCOTT_TERMINALS: 'echo' } })
  const path = join(stateDir, 'bot-items.sqlite')
  try {
    assert.ok(existsSync(path + '-wal'))
    assert.ok(existsSync(path + '-shm'))
  } finally { await assembled.close() }
  assert.equal(existsSync(path + '-wal'), false)
  assert.equal(existsSync(path + '-shm'), false)
})
