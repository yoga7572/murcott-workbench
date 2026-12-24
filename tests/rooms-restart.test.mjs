import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fixture, lib } from './rooms-fixtures/service.mjs'
import { fakeSeats, post } from './rooms-fixtures/seats.mjs'

function disk(t) {
  const dir = mkdtempSync(join(tmpdir(), 'room-reopen-')), db = join(dir, 'room.sqlite')
  // The host's ID allocator must not rewind on restart.
  let next = 0, now = 9000
  const seats = fakeSeats()
  const opened = []
  t.after(async () => {
    for (const s of opened) await s.close()
    rmSync(dir, { recursive: true, force: true })
  })
  function open(extra = {}) {
    const pair = fixture(t, { db, ids: () => 'disk-' + ++next, clock: () => ++now, seats, ...extra })
    opened.push(pair.service)
    return pair
  }
  return { open, seats }
}

test('a pending turn survives close/reopen; accepted but unanswered turns do not requeue, and replies survive a third open', async t => {
  const { open, seats } = disk(t)
  seats.waiting.add('2')
  const one = open()
  const g = await one.create()
  const m = await post(one.service, g, 1, '@everyone status')
  const [a, b] = m.turns.map(t => t.operationId)
  const first = { type: 'reply', first: true, text: 'persist first' }
  const more = { type: 'reply', first: false, text: 'persist second' }
  assert.deepEqual(seats.attempts.map(a => a.dedupeKey), [a])
  await one.service.close()
  assert.equal(seats.listeners.size, 0)
  seats.waiting.clear()
  const two = open().service
  await two.ready
  assert.deepEqual(seats.attempts.map(a => a.dedupeKey), [a, b])
  assert.equal(seats.ensured.at(-1).sessionId, m.turns[1].sessionId)
  await seats.event(a, first)
  await seats.event(a, more)
  const previous = two.read({ groupId: g.id })
  assert.deepEqual(previous.group, g)
  assert.equal(previous.messages[0].turns[0].reply, first.text)
  assert.equal(previous.messages[1].turns[0].reply, more.text)
  await two.close()
  const three = open().service
  await three.ready
  await seats.event(a, more)
  assert.deepEqual(three.read({ groupId: g.id }), previous)
  await seats.event(b, { type: 'unknown', reason: 'unknown_from_driver' })
  assert.equal(three.read({ groupId: g.id }).messages[0].turns[1].error, 'unknown_from_driver')
  await three.pump()
  assert.deepEqual(seats.attempts.map(a => a.dedupeKey), [a, b])
})

test('interruption after durable driver acceptance but before the room receipt replays the exact same body and key, accepted once', async t => {
  const { open, seats } = disk(t)
  class InterruptedBinding extends lib.store.BotGroupStore {
    bindWorker() { throw new Error('interrupted before room receipt') }
  }
  const first = open({ lib: { ...lib, store: { BotGroupStore: InterruptedBinding } } })
  const g = await first.create()
  await assert.rejects(post(first.service, g, 1, 'durable'), /before room receipt/)
  const before = seats.attempts[0]
  assert.equal(seats.accepted.size, 1)
  assert.equal(first.service.read({ groupId: g.id }).messages.length, 1)
  await first.service.close()
  const second = open().service
  await second.ready
  assert.deepEqual(seats.attempts, [before, before])
  assert.equal(seats.accepted.size, 1)
  await seats.event(before.dedupeKey, { type: 'reply', first: true, text: 'only once' })
  await second.pump()
  assert.deepEqual(seats.attempts, [before, before])
  assert.equal(second.read({ groupId: g.id }).messages[0].turns[0].reply, 'only once')
})

test('restart reconciles a saved stop fence if the conditional withdrawal failed; it does not resend or stop a session', async t => {
  const { open, seats } = disk(t)
  const one = open(), g = await one.create()
  const m = await post(one.service, g, 1, 'queued in driver')
  const cancel = seats.cancel
  seats.cancel = () => { throw new Error('driver not ready') }
  const [ack] = await one.service.stop(g.id, '1')
  assert.equal(ack.ok, false)
  assert.match(ack.refusal.message, /could not be confirmed/)
  await one.service.close()
  seats.cancel = cancel
  const two = open().service
  await two.ready
  assert.equal(seats.accepted.get(m.turns[0].operationId).state, 'cancelled')
  assert.equal(seats.attempts.length, 1)
  await seats.event(m.turns[0].operationId, { type: 'cancelled' })
  assert.equal(two.read({ groupId: g.id }).messages[0].turns[0].failure.code, 'groupTurnInactive')
})
