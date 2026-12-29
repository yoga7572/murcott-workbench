import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { statSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fixture } from './bots-fixtures/catalog.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'
import { openItems } from '../core/items/service.mjs'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { assemble } from '../core/rpc/assemble.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { groups, items } from '../core/items/lib/items-lib.generated.mjs'

function setup(t) {
  const f = fixture(t), bots = f.open(), bot = bots.create({ name: 'Fig' })
  const path = join(f.dir, 'bot-items.sqlite'), notices = []
  let at = 1_700_000_000_000, service
  const open = () => openItems({ path, bots, clock: () => at, emit: event => {
    for (const names of Object.values(event.itemUids ?? {}))
      for (const uid of names) assert.ok(service.store().get(uid), 'notice after write')
    assert.deepEqual(event.needsYou, service.needsYou())
    notices.push(event)
  } })
  service = open()
  t.after(() => service.dispose())
  const add = (title, options = {}) => service.add(bot.id, { title, ...options })
  return { f, bots, bot, path, notices, add, clock: () => at, move: ms => { at += ms },
    get service() { return service }, reopen() { service.dispose(); service = open() } }
}

test('seven groups from the four bot writes and owner snooze; file and seen mark survive reopen', async t => {
  const s = setup(t), { bot, service, add } = s
  const stale = add('Stale')
  s.move(items.BOT_ITEM_DAY_MS * 5)
  const planned = add('Planned'), working = add('Working', { status: 'working' })
  service.comment(working.uid, 'Work underway')
  const waiting = add('Waiting'), asks = add('Needs you'), snoozed = add('Snoozed'), closed = add('Closed')
  service.set(waiting.uid, { status: 'waiting', note: 'Waiting for delivery' })
  service.set(asks.uid, { status: 'needs_you', comment: 'Please decide' })
  service.ownerSnooze({ items: [{ uid: snoozed.uid, othersLastEventId: snoozed.eventId }], until: s.clock() + 1000 },
    [service.store().get(snoozed.uid)])
  service.close(closed.uid, 'done', 'Finished')
  const read = () => s.service.views(s.service.store().list({ botId: bot.id, statuses: items.BOT_ITEM_STATUSES, limit: 100 }).items)
  const view = await read(), grouped = groups.groupBotItems(view, 2, s.clock(), 'e0')
  assert.deepEqual(Object.fromEntries(Object.entries(grouped).map(([name, rows]) => [name, rows.map(row => row.uid)])), {
    needs_you: [asks.uid], working: [working.uid], waiting: [waiting.uid], planned: [planned.uid],
    snoozed: [snoozed.uid], stale: [stale.uid], closed: [closed.uid]
  })
  const history = () => view.map(row => s.service.store().events(row.uid, 0, 100))
  const events = history(), latest = service.store().latestEventId(bot.id)
  s.bots.itemsSeen.advance(bot.id, latest)
  s.reopen()
  assert.deepEqual(await read(), view); assert.deepEqual(history(), events)
  s.f.close(); assert.equal(s.f.open().itemsSeen.of(bot.id), latest)
})

test('one committed notice per successful write, none on refusal; 101 targets trigger a whole read', t => {
  const { service, bot, notices, add } = setup(t)
  const row = add('One')
  service.set(row.uid, { status: 'needs_you', comment: 'Please decide' })
  service.comment(row.uid, 'More details'); service.close(row.uid, 'done')
  assert.equal(notices.length, 4)
  for (const notice of notices) {
    assert.deepEqual(notice.botIds, [bot.id]); assert.deepEqual(notice.kinds, ['items'])
    assert.deepEqual(notice.itemUids, { [bot.id]: [row.uid] })
  }
  assert.deepEqual(notices.map(n => n.needsYou.counts[bot.id] ?? 0), [0, 1, 1, 0])
  assert.throws(() => add(''), { code: 'invalid_argument' })
  assert.throws(() => service.add('missing', { title: 'Missing bot' }), { code: 'bot_not_found' })
  assert.equal(notices.length, 4)
  const rows = Array.from({ length: 101 }, (_, i) => service.store().get(add('Batch ' + i).uid))
  const count = notices.length
  service.ownerStatus({ uids: rows.map(row => row.uid), to: 'done' }, rows)
  assert.equal(notices.length, count + 1)
  assert.deepEqual(notices.at(-1).botIds, [bot.id])
  assert.equal(notices.at(-1).itemUids?.[bot.id], undefined)
})

test('snoozed Needs you leaves count and comes back at staleInMs', t => {
  const s = setup(t), { service, bot } = s
  const made = s.add('Ask')
  service.set(made.uid, { status: 'needs_you', comment: 'Choose' })
  const row = service.store().get(made.uid)
  assert.equal(service.needsYou().counts[bot.id], 1)
  service.ownerSnooze({ items: [{ uid: row.uid, othersLastEventId: row.lastEventId }], until: s.clock() + 1000 }, [row])
  assert.equal(service.needsYou().counts[bot.id], undefined)
  assert.equal(service.needsYou().staleInMs, 1000)
  s.move(999); assert.equal(service.needsYou().staleInMs, 1)
  s.move(1); assert.equal(service.needsYou().counts[bot.id], 1)
  assert.equal(service.needsYou().staleInMs, undefined)
})

test('item database and side files are private', t => {
  const s = setup(t); s.add('Keep')
  for (const file of [s.path, s.path + '-wal', s.path + '-shm']) assert.equal(statSync(file).mode & 0o777, 0o600)
})

test('a file as parent refuses every item method without disabling bot list', async t => {
  const f = fixture(t), bots = f.open(), wire = ownerWire(); t.after(wire.close)
  const parent = join(f.dir, 'not-a-dir'); writeFileSync(parent, 'keep me')
  const service = openItems({ path: join(parent, 'items.sqlite'), bots, emit: wire.emit })
  t.after(() => service.dispose())
  registerBotsRpc(wire.host, bots, { items: service })
  const { bot } = await wire.ok('bots.create', { name: 'Fig' })
  for (const method of ['list', 'show', 'status', 'snooze', 'opened', 'comment', 'reassign', 'mark'])
    assert.equal((await wire.send('bots.items.owner.' + method, { botId: bot.id })).error.code, 'items_unavailable')
  assert.deepEqual(await wire.ok('bots.list'), { bots: [bot] })
})

test('assemble still starts when the item database path is a folder', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'items-host-')), stateDir = join(dir, 'state')
  mkdirSync(join(stateDir, 'bot-items.sqlite'), { recursive: true })
  const host = createRpcHost(), assembled = await assemble(host, { stateDir, env: { HOME: dir, MURCOTT_TERMINALS: 'echo' } })
  t.after(async () => { await assembled.close(); rmSync(dir, { recursive: true, force: true }) })
  const frames = [], wire = host.connection({ sendText: text => frames.push(JSON.parse(text)) })
  t.after(wire.onClose)
  await wire.onText(JSON.stringify({ id: 'create', method: 'bots.create', params: { name: 'Fig' } }))
  const bot = frames.at(-1).result.bot
  await wire.onText(JSON.stringify({ id: 'list', method: 'bots.items.owner.list', params: { botId: bot.id } }))
  assert.equal(frames.at(-1).error.code, 'items_unavailable')
  await wire.onText(JSON.stringify({ id: 'bots', method: 'bots.list' }))
  assert.deepEqual(frames.at(-1).result, { bots: [bot] })
  assert.ok(statSync(join(stateDir, 'bot-items.sqlite')).isDirectory())
})
