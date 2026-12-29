import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { fixture } from './bots-fixtures/catalog.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { openItems } from '../core/items/service.mjs'
import { items, itemSchema } from '../core/items/lib/items-lib.generated.mjs'

async function setup(t) {
  const wire = ownerWire(), f = fixture(t, { emit: wire.emit }), bots = f.open()
  t.after(wire.close)
  const at = 1_700_000_000_000
  const service = openItems({ path: join(f.dir, 'bot-items.sqlite'), bots, emit: wire.emit, clock: () => at })
  t.after(() => service.dispose())
  registerBotsRpc(wire.host, bots, { items: service })
  await wire.subscribe()
  const { bot } = await wire.ok('bots.create', { name: 'Fig' }), botId = bot.id
  const ok = (name, params = {}) => wire.ok('bots.items.owner.' + name, { botId, ...params })
  const fail = async (name, params, code, message) => {
    const r = await wire.send('bots.items.owner.' + name, { botId, ...params })
    assert.equal(r.ok, false, name); assert.equal(r.error.code, code, name)
    if (message) assert.equal(r.error.message, message)
    assert.deepEqual(wire.notices(), [])
  }
  const add = (title = 'Item', options = {}) => service.add(botId, { title, ...options })
  return { wire, bots, botId, service, at, ok, fail, add }
}
function schemaEqual(schema, data) {
  assert.deepEqual(schema.parse(data), data, 'schema must not salvage away rows')
  return data
}

test('list and show read schemas: empty, full, summary, needs-you, named and scoped', async t => {
  const s = await setup(t)
  const list = async p => schemaEqual(itemSchema.BotItemsListReadSchema, await s.ok('list', p))
  assert.deepEqual(await list(), { items: [], counts: {}, seenEventId: 'e0' })
  const first = s.add('One', { description: 'Description', doneMeans: 'Definition', links: [
    { kind: 'file', ref: 'note.txt' }, { kind: 'url', ref: 'https://example.com' },
    { kind: 'pr', ref: 'team/repo#1' }, { kind: 'automation', ref: 'a1' }, { kind: 'dispatch', ref: 'd1' }
  ] }), second = s.add('Two')
  s.service.set(second.uid, { status: 'needs_you', comment: 'Choose' })
  const full = await list()
  assert.equal(full.items.length, 2); assert.deepEqual(full.counts, { planned: 1, needs_you: 1 })
  const shown = schemaEqual(itemSchema.BotItemShowReadSchema, await s.ok('show', { item: first.uid }))
  assert.deepEqual(shown.item, full.items.find(i => i.uid === first.uid))
  assert.equal(shown.item.description, 'Description'); assert.equal(shown.item.doneMeans, 'Definition')
  assert.equal(shown.item.links.find(l => l.kind === 'dispatch').state, 'unknown')
  assert.equal(shown.events.length, 1)
  const summary = (await list({ summary: true })).items.find(i => i.uid === first.uid)
  assert.equal(summary.description, null); assert.equal(summary.doneMeans, null); assert.equal(summary.descriptionSnippet, 'Description')
  assert.deepEqual((await list({ needsYouOnly: true })).items.map(i => i.uid), [second.uid])
  assert.deepEqual((await list({ needsYouOnly: true })).counts, {})
  assert.deepEqual((await list({ uids: [first.uid] })).items.map(i => i.uid), [first.uid])
  assert.deepEqual((await list({ uids: [first.uid], needsYouOnly: true })).items, [])
  assert.equal((await list({ chatId: shown.item.chat.id })).items.length, 2)
  assert.equal((await list({ chatIds: [shown.item.chat.id], person: null })).items.length, 2)
  assert.equal((await list({ chatIds: ['different'], everyone: true })).items.length, 0)
  await s.fail('list', { closedLimit: 0 }, 'invalid_params')
  await s.fail('show', { item: 'no-item' }, 'not_found')
})

test('three pages of closed items without loss or duplicates, tied timestamps', async t => {
  const s = await setup(t), open = s.add('Open')
  const closed = Array.from({ length: 5 }, (_, i) => s.add('Closed ' + i))
  for (const row of closed) s.service.close(row.uid, 'done')
  const a = await s.ok('list', { closedLimit: 2 })
  assert.equal(a.items[0].uid, open.uid); assert.equal(a.items.length, 3)
  const b = await s.ok('list', { closedLimit: 2, closedOnly: true, closedCursor: a.nextClosedCursor })
  const c = await s.ok('list', { closedLimit: 2, closedOnly: true, closedCursor: b.nextClosedCursor })
  assert.equal(b.items.length, 2); assert.equal(c.items.length, 1); assert.equal(c.nextClosedCursor, undefined)
  assert.deepEqual([...a.items.slice(1), ...b.items, ...c.items].map(row => row.uid).sort(), closed.map(row => row.uid).sort())
  await s.fail('list', { closedCursor: 'broken' }, 'invalid_argument', 'That --cursor is not one this list printed.')
})

test('show pages forward and backward without losing events', async t => {
  const s = await setup(t), row = s.add(), size = items.BOT_ITEM_LIMITS.eventsPage
  for (let i = 0; i < size + 2; i++) s.service.comment(row.uid, 'Comment ' + i)
  const a = await s.ok('show', { item: row.uid }), b = await s.ok('show', { item: row.uid, after: a.nextCursor })
  const c = await s.ok('show', { item: row.uid, newest: true }), d = await s.ok('show', { item: row.uid, newest: true, before: c.earlierCursor })
  assert.equal(a.events.length, size); assert.equal(c.events.length, size)
  assert.equal(b.events.length, 3); assert.equal(d.events.length, 3)
  assert.equal(b.nextCursor, undefined); assert.equal(d.earlierCursor, undefined)
  assert.deepEqual([...a.events, ...b.events], [...d.events, ...c.events])
  await s.fail('show', { item: row.uid, after: 'bad' }, 'invalid_argument')
})

test('owner status: six statuses, wrong note and targets are refused atomically', async t => {
  const s = await setup(t), row = s.add()
  for (const status of ['working', 'waiting', 'needs_you', 'planned', 'done', 'canceled']) {
    const result = await s.ok('status', { items: [row.uid], status, ...(status === 'waiting' && { note: 'Wait for delivery' }) })
    assert.equal(result.items[0].uid, row.uid); assert.match(result.items[0].eventId, /^e\d+$/)
    assert.equal(result.items[0].woke, false); assert.equal(s.service.store().get(row.uid).status, status)
    assert.equal(s.wire.notices().length, 1)
  }
  const other = s.bots.create({ name: 'Pear' }), foreign = s.service.add(other.id, { title: 'Other' })
  const local = s.add('Local'), before = s.service.store().get(local.uid), oldForeign = s.service.store().get(foreign.uid)
  await s.fail('status', { items: [local.uid], status: 'waiting' }, 'invalid_argument', 'Say what it waits on.')
  await s.fail('status', { items: [local.uid, foreign.uid], status: 'done' }, 'not_found')
  await s.fail('status', { items: [local.uid, 'missing'], status: 'done' }, 'not_found')
  assert.deepEqual(s.service.store().get(local.uid), before); assert.deepEqual(s.service.store().get(foreign.uid), oldForeign)
})

test('snooze checks the others event, null unsnoozes', async t => {
  const s = await setup(t), row = s.add(), changed = s.service.set(row.uid, { status: 'needs_you', comment: 'Choose' })
  const params = event => ({ items: [{ item: row.uid, othersLastEventId: items.botItemEventId(event) }], until: s.at + 1000 })
  await s.fail('snooze', params(row.eventId), 'item_changed')
  assert.match((await s.ok('snooze', params(changed.eventId))).items[0].eventId, /^e\d+$/)
  assert.equal(s.service.store().get(row.uid).snoozedUntil, s.at + 1000)
  assert.match((await s.ok('snooze', { ...params(changed.eventId), until: null })).items[0].eventId, /^e\d+$/)
  assert.equal(s.service.store().get(row.uid).snoozedUntil, null)
})

test('opened clamps and only advances, emits one scoped notice when moved', async t => {
  const s = await setup(t), row = s.add(), another = s.service.comment(row.uid, 'Next')
  assert.deepEqual(await s.ok('opened', { seenEventId: items.botItemEventId(row.eventId) }), { seenEventId: items.botItemEventId(row.eventId) })
  assert.deepEqual(s.wire.notices(), [{ type: 'botsChanged', kinds: ['bot'], botIds: [s.botId] }])
  assert.deepEqual(await s.ok('opened', { seenEventId: 'e0' }), { seenEventId: items.botItemEventId(row.eventId) })
  assert.deepEqual(s.wire.notices(), [])
  assert.deepEqual(await s.ok('opened', { seenEventId: 'e99999' }), { seenEventId: items.botItemEventId(another.eventId) })
  assert.equal(s.wire.notices().length, 1)
  const listed = await s.wire.ok('bots.list')
  assert.equal(listed.bots[0].itemsSeen, another.eventId)
  assert.deepEqual(listed.needsYou, {}); assert.equal(listed.needsYouAt, s.at); assert.deepEqual(listed.needsYouOthersLast, {})
  for (const key of ['itemsCleared', 'itemActivityMarks']) assert.equal(key in listed.bots[0], false)
  await s.fail('opened', { seenEventId: 'bad' }, 'invalid_argument')
})

test('exact refusal texts, no writes, all eight methods real and private', async t => {
  const s = await setup(t), row = s.add(), before = s.service.store().events(row.uid, 0, 100)
  const inputs = {
    list: {}, show: { item: row.uid }, status: { items: [row.uid], status: 'planned' },
    snooze: { items: [{ item: row.uid, othersLastEventId: 'e1' }], until: null }, opened: {},
    comment: { item: row.uid, text: 'Do not store' }, reassign: { item: row.uid, assignee: { kind: 'owner' } }, mark: { marks: {} }
  }
  await s.fail('comment', inputs.comment, 'invalid_argument', 'Comments on an item do not reach the bot yet. Write to it in its chat.')
  await s.fail('reassign', inputs.reassign, 'invalid_argument', 'Murcott cannot give an item to someone else yet.')
  await s.fail('mark', inputs.mark, 'method_not_found', 'Unknown method')
  assert.deepEqual(s.service.store().events(row.uid, 0, 100), before)
  for (const [name, params] of Object.entries(inputs)) await s.wire.send('bots.items.owner.' + name, { botId: s.botId, ...params })
  const handlers = new Map()
  registerBotsRpc({ method: (name, fn) => handlers.set(name, fn), stream() {} }, s.bots, { items: s.service })
  for (const [name, params] of Object.entries(inputs)) {
    const method = 'bots.items.owner.' + name
    assert.equal(s.wire.host.calls().find(call => call.method === method).source, 'real')
    assert.throws(() => handlers.get(method)({ botId: s.botId, ...params }, { caller: { kind: 'bot' } }), { code: 'forbidden' })
  }
})

test('deletion cancels items and removes needs-you count and seen mark', async t => {
  const s = await setup(t), row = s.add()
  s.service.set(row.uid, { status: 'needs_you', comment: 'Choose' }); await s.ok('opened')
  assert.ok(s.bots.itemsSeen.of(s.botId)); assert.equal((await s.wire.ok('bots.list')).needsYou[s.botId], 1)
  assert.deepEqual(await s.wire.ok('bots.delete', { botId: s.botId }), { deleted: true })
  assert.equal(s.service.store().get(row.uid).status, 'canceled'); assert.equal(s.bots.itemsSeen.of(s.botId), undefined)
  assert.deepEqual((await s.wire.ok('bots.list')).needsYou, {})
})

test('an open window hears a new item and reads only the named UID', async t => {
  const s = await setup(t), frames = []
  const second = s.wire.host.connection({ sendText: text => frames.push(JSON.parse(text)) })
  t.after(second.onClose)
  await second.onText(JSON.stringify({ id: 'events', method: 'runtime.clientEvents.subscribe', stream: true }))
  assert.equal(frames.at(-1).result.type, 'ready')
  const row = s.add('New after open'), event = frames.at(-1).result
  assert.deepEqual(event.itemUids, { [s.botId]: [row.uid] })
  const named = await s.ok('list', { uids: event.itemUids[s.botId] })
  assert.equal(named.items.length, 1); assert.equal(named.items[0].uid, row.uid)
})
