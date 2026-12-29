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
  return { open, seats, db }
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

const replyFor = (message, id) => message.turns.find(turn => turn.botId === id).operationId
const quotations = (seats, message, id) =>
  JSON.parse(seats.accepted.get(replyFor(message, id)).body.split('\n')[1]).map(row => row.text)

test('the reply boundary survives restart even if two members stopped in the same millisecond', async t => {
  const { open, seats } = disk(t)
  const { service: s, create } = open({ clock: () => 4000 })
  const g = await create()
  const first = await post(s, g, 1, '@Aster @Birch compare')
  await seats.event(replyFor(first, '2'), { type:'reply', first:true, text:'early Birch' })
  await seats.event(replyFor(first, '1'), { type:'reply', first:true, text:'later Aster' })
  await s.close()
  const { service: resumed } = open({ clock: () => 2000 })
  const second = await post(resumed, g, 2, '@Aster @Birch next')
  assert.deepEqual(quotations(seats,second,'1'),[])
  assert.deepEqual(quotations(seats,second,'2'),['later Aster'])
})

test('a late reply on an old post is newer than a reply on a newer post', async t => {
  const { open, seats } = disk(t)
  const { service:s,create }=open()
  const g=await create()
  const slow=await post(s,g,1,'@Birch slow')
  const mine=await post(s,g,2,'@Aster quickly')
  await post(s,g,3,'@Birch before the boundary')
  await seats.event(replyFor(mine,'1'),{type:'reply',first:true,text:'Aster finished'})
  await post(s,g,4,'@Birch after the boundary')
  await seats.event(replyFor(slow,'2'),{type:'reply',first:true,text:'late result'})
  const next=await post(s,g,5,'@Aster next')
  assert.deepEqual(quotations(seats,next,'1'),['@Birch after the boundary','late result'])
})

test('supplements advance only their own discussion, and room deletion clears its marks', async t => {
  const { open, seats, db } = disk(t)
  const { service:s, create }=open()
  const base=await create()
  const { group:g, threadId }=await s.newThread(base.id)
  const main=await post(s,g,1,'@Aster main')
  await seats.event(replyFor(main,'1'),{type:'reply',first:true,text:'main only'})
  const side=await post(s,g,2,'@Aster side',{threadId})
  const other=await post(s,g,3,'@Birch check',{threadId})
  await seats.event(replyFor(side,'1'),{type:'reply',first:true,text:'side only'})
  await seats.event(replyFor(other,'2'),{type:'reply',first:true,text:'second result'})
  await seats.event(replyFor(side,'1'),{type:'reply',first:false,text:'extra',eventId:'again'})
  await seats.event(replyFor(side,'1'),{type:'reply',first:false,text:'extra',eventId:'again'})
  const next=await post(s,g,4,'@Aster @Birch next',{threadId})
  assert.deepEqual(quotations(seats,next,'1'),[])
  assert.deepEqual(quotations(seats,next,'2'),['extra'])
  const second=await create()
  const separate=await post(s,second,5,'@Birch independent')
  await seats.event(replyFor(separate,'2'),{type:'reply',first:true,text:'keep this'})
  const read=new lib.Database(db)
  try {
    const marks=id=>read.prepare('SELECT count(*) AS n FROM room_reply_marks WHERE group_id=?').get(id).n
    assert.equal(marks(g.id),4)
    await s.delete(g.id)
    assert.equal(marks(g.id),0)
    assert.equal(marks(second.id),1)
  } finally { read.close() }
})

test('quoted history stays bounded, including a delayed reply older than the forty-post window', async t => {
  const { open, seats }=disk(t)
  const { service:s,create }=open()
  const g=await create()
  const first=await post(s,g,1,'@Birch deliberate delay')
  for(let i=2;i<45;i++) await post(s,g,i,'@Birch '+i+'-'+ '橘'.repeat(980))
  await seats.event(replyFor(first,'2'),{type:'reply',first:true,text:'late arrival'})
  const now=await post(s,g,45,'@Aster now')
  const rows=quotations(seats,now,'1')
  assert.equal(rows.at(-1),'late arrival')
  assert.ok(rows.some(row=>row.startsWith('@Birch 44-')))
  assert.ok(!rows.some(row=>row.startsWith('@Birch 2-')))
  assert.ok(seats.accepted.get(replyFor(now,'1')).body.split('\n')[1].length<=24000)
})
