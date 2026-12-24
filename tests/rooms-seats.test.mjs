import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, lib } from './rooms-fixtures/service.mjs'
import { fakeSeats, post } from './rooms-fixtures/seats.mjs'
const setup = (t, options) => {
  const seats = fakeSeats()
  return { seats, ...fixture(t, { seats, ...options }) }
}
const op = msg => msg.turns[0].operationId

test('one mention, several mentions, and no mention reserve exactly the library audience in every reply mode', async t => {
  const { service: s, seats, create, bots } = setup(t)
  let g = await create(), i = 0
  for (const mode of [g.replyMode, { kind: 'all' }, { kind: 'mentions' }]) {
    g = await s.update({ groupId: g.id, revision: g.revision, replyMode: mode })
    for (const text of ['@Birch hello', '@Aster @Birch hello', 'hello']) {
      const before = seats.accepted.size
      const msg = await post(s, g, ++i, text)
      assert.deepEqual(lib.schema.BotGroupMessageSchema.parse(msg), msg)
      const ids = lib.mentions.botGroupAudience(text, g, bots)
      assert.deepEqual(msg.turns.map(t => t.botId), ids)
      assert.equal(seats.accepted.size - before, ids.length)
      for (const turn of msg.turns) {
        const entry = seats.accepted.get(turn.operationId)
        assert.equal(entry.seat, turn.sessionId)
        assert.deepEqual(entry.origin, { kind: 'room', groupId: g.id, messageId: msg.id, botId: turn.botId })
      }
    }
  }
  await assert.rejects(post(s, g, ++i, '@stranger hello'), /mention/i)
})

test('the body includes only unseen history and the current post; a second mention does not repeat the first', async t => {
  const { service: s, seats, create } = setup(t)
  const g = await create()
  const a = await post(s, g, 1, '@Aster before')
  await seats.event(op(a), { type: 'reply', first: true, text: 'Aster answer' })
  const b = await post(s, g, 2, '@Birch first')
  const body = seats.accepted.get(op(b)).body
  for (const line of ['@Aster before', 'Aster answer', '@Birch first']) assert.ok(body.includes(line))
  await post(s, g, 3, '@Aster between')
  const b2 = await post(s, g, 4, '@Birch second')
  const body2 = seats.accepted.get(op(b2)).body
  assert.match(body2, /@Aster between/)
  assert.match(body2, /@Birch second/)
  assert.doesNotMatch(body2, /@Aster before|Aster answer|@Birch first/)
})

test('no seat leaves a pending turn, next pump submits it once to its member session', async t => {
  const { service: s, seats, create } = setup(t)
  const g = await create()
  seats.waiting.add('2')
  const m = await post(s, g, 1, '@Birch queued')
  await s.pump()
  assert.equal(seats.attempts.length, 0)
  seats.waiting.clear()
  await Promise.all([s.pump(), s.pump()])
  assert.deepEqual(seats.attempts.map(a => a.dedupeKey), [op(m)])
  assert.deepEqual(seats.ensured.at(-1), { groupId: g.id, sessionId: m.turns[0].sessionId, botId: '2' })
})

test('only the bound outbox can finish a turn; failures and unknowns are saved and never retried', async t => {
  const { service: s, seats, create, events } = setup(t)
  const g = await create()
  for (const [i, type] of ['reply', 'failed', 'unknown'].entries()) {
    const m = await post(s, g, i + 1, '@Birch status')
    const event = { type, text: 'words', first: true, reason: type + '-reason' }
    const saved = () => s.read({ groupId: g.id }).messages.at(-1).turns[0]
    const n = events.length
    await seats.event(op(m), event, { outboxId: 'wrong' })
    assert.deepEqual(saved(), m.turns[0]); assert.equal(events.length, n)
    await seats.event(op(m), event)
    assert.deepEqual(events.at(-1), { type: 'botsChanged', kinds: ['groups'], groupIds: [g.id] })
    if (type === 'reply') assert.equal(saved().reply, 'words')
    else assert.equal(saved().error, type + '-reason')
    await seats.event(op(m), event)
    assert.equal(events.length, n + 1)
    await s.pump()
  }
  assert.equal(seats.attempts.length, 3)
})

test('follow-up replies are visible in the same thread and replay once; @ mentions in either reply cannot reserve work', async t => {
  const { service: s, seats, create, events } = setup(t)
  const g = await create()
  const { threadId } = await s.newThread(g.id)
  const m = await post(s, g, 1, '@Aster work', { threadId })
  const q = { groupId: g.id, threadId }
  const first = { type: 'reply', first: true, text: 'Waiting @Birch' }
  const extra = { type: 'reply', first: false, text: 'Answer @Birch' }
  await seats.event(op(m), first)
  const before = s.read(q).messages[0], n = events.length
  await seats.event(op(m), extra); await seats.event(op(m), extra); await seats.event(op(m), first)
  assert.equal(events.length, n + 1)
  const page = s.read(q)
  assert.deepEqual(page.messages[0], before)
  assert.equal(page.messages.length, 2)
  const next = lib.schema.BotGroupMessageSchema.parse(page.messages[1])
  assert.deepEqual(next.author, { kind: 'bot', id: '1', name: 'Aster' })
  assert.equal(next.text, extra.text); assert.equal(next.threadId, threadId)
  assert.equal(next.rootRequestId, m.id); assert.equal(next.turns[0].reply, extra.text)
  assert.equal(next.turns[0].sessionId, m.turns[0].sessionId)
  assert.equal(s.list()[0].latest.text, extra.text)
  assert.equal(s.read({ groupId: g.id }).messages.length, 0)
  assert.deepEqual(s.turnRows({ ...q, operationId: op(m) }), [])
  await s.pump(); assert.equal(seats.attempts.length, 1)
})

test('stop cancels pending and queued work, stops a sent seat, and fences follow-ups without losing historical replies', async t => {
  const { service: s, seats, create } = setup(t)
  let g = await create(['1', '2', '3'])
  seats.waiting.add('1')
  const m = await post(s, g, 1, '@everyone hello')
  const [a, b, c] = m.turns.map(t => t.operationId)
  seats.accepted.get(c).state = 'sent'
  const { threadId } = await s.newThread(g.id)
  const other = await post(s, g, 2, '@Birch thread', { threadId })
  assert.deepEqual(await s.stop(g.id), [{ ok: true }, { ok: true }, { ok: true }])
  assert.deepEqual(seats.cancelled, [seats.accepted.get(b).id])
  assert.deepEqual(seats.interrupted, [seats.accepted.get(c).id])
  assert.equal(seats.accepted.get(c).state, 'sent')
  assert.equal(seats.accepted.get(op(other)).state, 'queued')
  await seats.event(b, { type: 'cancelled' })
  await seats.event(c, { type: 'reply', first: true, text: 'already ran' })
  await seats.event(c, { type: 'reply', first: false, text: 'late report' })
  seats.waiting.clear(); await s.pump()
  assert.ok(!seats.accepted.has(a))
  const page = s.read({ groupId: g.id }); g = page.group
  assert.equal(g.revision, 2)
  assert.equal(g.members[0].stoppedThroughSequence, m.sequence)
  assert.equal(page.messages[0].turns[0].failure.code, 'groupTurnInactive')
  assert.equal(page.messages[0].turns[1].failure.code, 'groupTurnInactive')
  assert.equal(page.messages[0].turns[2].reply, 'already ran')
  assert.equal(page.messages[1].fromReports, true)
  assert.ok(!('rootRequestId' in page.messages[1]))
  const fresh = await post(s, g, 3, '@Aster after')
  assert.ok(seats.accepted.has(op(fresh)))
})

test('simultaneous sends have distinct sequences; replay is idempotent and reused IDs cannot change body or room', async t => {
  const { service: s, seats, create } = setup(t)
  const g = await create()
  const both = await Promise.all([post(s, g, 1, 'one'), post(s, g, 2, 'two')])
  assert.deepEqual(both.map(m => m.sequence), [1, 2])
  assert.deepEqual(s.read({ groupId: g.id }).messages, both)
  assert.deepEqual(await post(s, g, 1, 'one'), both[0])
  await assert.rejects(post(s, g, 1, 'different'), { code: 'groupMessageIdReused' })
  await assert.rejects(post(s, await create(), 1, 'one'), { code: 'groupMessageIdReused' })
  assert.equal(seats.attempts.length, 2)
})

test('removal withdraws queued work and freezes that session; a rejoined bot never receives its old receipts', async t => {
  const { service: s, seats, create } = setup(t)
  const g = await create()
  const m = await post(s, g, 1, '@Birch pending')
  const removed = await s.update({ groupId: g.id, revision: 1, botIds: ['1'] })
  assert.deepEqual(seats.cancelled, [seats.accepted.get(op(m)).id])
  await s.update({ groupId: g.id, revision: removed.revision, botIds: ['1', '2'] })
  await seats.event(op(m), { type: 'reply', first: true, text: 'not for the new session' })
  const { group, messages } = s.read({ groupId: g.id })
  assert.notEqual(group.members[1].sessionId, m.turns[0].sessionId)
  assert.equal(messages[0].turns[0].revoked, true)
  assert.equal(messages[0].turns[0].reply, undefined)
  const next = await post(s, group, 2, '@Birch fresh')
  await s.delete(g.id)
  assert.equal(seats.cancelled.at(-1), seats.accepted.get(op(next)).id)
  await seats.event(op(next), { type: 'reply', first: true, text: 'after deletion' })
  assert.deepEqual(s.list(), [])
})

test('a member whose CLI does not stop is not reported as stopped', async t => {
  const { service: s, seats, create } = setup(t), g = await create()
  const m = await post(s, g, 1, '@Birch hello'), entry = seats.accepted.get(op(m))
  entry.state = 'sent'; seats.deaf.add(entry.id)
  const results = await s.stop(g.id)
  assert.equal(results.filter(r => !r.ok).length, 1); assert.match(results.find(r => !r.ok).refusal.message, /has not stopped/)
  await seats.event(op(m), { type: 'failed', reason: 'interrupted' })
  assert.equal(s.read({ groupId: g.id }).messages[0].turns[0].failure.code, 'groupTurnInactive')
})
