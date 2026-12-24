import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRoomSeats } from '../core/rooms/seats.mjs'

const member = { groupId:'g', botId:'b', sessionId:'s' }
function bindings(t, overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'seat-bind-')), rows = [], opens = []
  const deps = { db:join(root, 'bridge.db'), driver:{ seats:() => rows },
    roster:{ list:async () => [{id:'b', name:'Birch', agent:'codex'}] }, placeOf:id => 'ws:' + id,
    openSeat:async input => {
      opens.push(input)
      const id = 'tab:' + opens.length
      rows.push({ id }); return id
    }, clock:() => 42, ...overrides }
  let bridge = createRoomSeats(deps)
  t.after(async () => { try { await bridge.close() } finally { rmSync(root, { recursive:true, force:true }) } })
  return { get b() { return bridge }, deps, opens, rows,
    async restart() { await bridge.close(); bridge = createRoomSeats(deps) } }
}

test('concurrent opens share a result; persistent bindings separate rooms and thread sessions', async t => {
  const x = bindings(t)
  const same = await Promise.all([x.b.ensure(member), x.b.ensure({...member})])
  assert.deepEqual(same, ['tab:1','tab:1'])
  assert.deepEqual(x.opens, [{workspace:'ws:g', agent:'codex', title:'Birch', botId:'b', after:null}])
  await x.restart()
  assert.equal(await x.b.ensure(member), 'tab:1')
  assert.equal(await x.b.ensure({...member, sessionId:'thread'}), 'tab:2')
  assert.equal(await x.b.ensure({...member, groupId:'another'}), 'tab:3')
  assert.equal(x.opens.length, 3)
})

test('waiting, unknown and recoverable faults keep their tab; a gone tab is replaced', async t => {
  const x = bindings(t)
  const id = await x.b.ensure(member)
  for (const state of ['blocked','permission','unknown','stuck']) {
    Object.assign(x.rows[0], { state, fault:state === 'stuck' ? 'event_timeout' : null })
    assert.equal(await x.b.ensure(member), id)
  }
  x.rows.splice(0)
  assert.equal(await x.b.ensure(member), 'tab:2')
  x.rows[0].fault = 'terminal_gone'
  assert.equal(await x.b.ensure(member), 'tab:3')
  x.rows.at(-1).hookState = 'ended'
  assert.equal(await x.b.ensure(member), 'tab:4')
})

test('missing workspace and failed opens never bind a half-open tab; retries may succeed', async t => {
  let place = null, refusal = 'agent_not_installed', calls = 0
  const x = bindings(t, { placeOf:async () => place, openSeat() {
    ++calls
    if (refusal) throw Object.assign(new Error('host detail'), { code:refusal })
    return 'opened'
  } })
  await assert.rejects(x.b.ensure(member), {code:'room_workspace_missing', message:/workspace/})
  assert.equal(calls, 0)
  place = 'home'
  for (refusal of ['agent_not_installed','agent_not_supported']) {
    const results = await Promise.allSettled([x.b.ensure(member),x.b.ensure(member)])
    for (const result of results) {
      assert.equal(result.status, 'rejected'); assert.equal(result.reason.code, refusal)
      assert.match(result.reason.message, /codex.*host detail/)
    }
    await x.restart()
  }
  refusal = null
  assert.equal(await x.b.ensure(member), 'opened'); assert.equal(calls, 3)
})

import { fixture as seatFixture } from './seat-fixtures/driver.mjs'
const options = {origin:{kind:'room',groupId:'g',botId:'b',messageId:'message'}, dedupeKey:'op-1'}

test('driver receives the exact body and origin; the receipt survives restart and a replacement tab', async t => {
  const f = seatFixture(t, false)
  const x = bindings(t, {driver:f.d})
  const body = '上下文\n\n  body, unmodified\t '
  const ack = x.b.enqueue('a', body, options)
  assert.deepEqual(ack, {id:String(f.rows()[0].id)})
  assert.deepEqual(x.b.enqueue('a', body, options), ack)
  assert.equal(f.rows()[0].body, body); assert.deepEqual(f.rows()[0].origin, options.origin)
  f.restart(); f.add('replacement', false)
  x.deps.driver = f.d; await x.restart()
  assert.deepEqual(x.b.enqueue('replacement', body, options), ack)
  assert.throws(() => x.b.enqueue('replacement', 'different', options), /conflict/)
  assert.equal(f.rows().length, 1); assert.deepEqual(f.rows('replacement'), [])
})

test('cancel withdraws only this room receipt in queued state; it never interrupts a sent turn', async t => {
  const f = seatFixture(t, false)
  const x = bindings(t, {driver:f.d})
  const sent = x.b.enqueue('a', 'in flight', options)
  const queued = x.b.enqueue('a', 'not sent', {...options, dedupeKey:'op-2'})
  const foreign = f.enqueue('outside', {origin:{kind:'other'}})
  await f.tick()
  assert.equal(x.b.cancel(sent.id), false); assert.equal(x.b.cancel(queued.id), true)
  assert.equal(x.b.cancel(queued.id), false); assert.equal(x.b.cancel(String(foreign.id)), false)
  assert.equal(x.b.cancel('0' + sent.id), false)
  assert.deepEqual(f.rows().map(r => r.status), ['sent','cancelled','queued'])
  assert.deepEqual(f.sent.map(r => r.text), ['in flight'])
})

test('a member\'s session names its seat and back, also after a restart and a replaced tab', async t => {
  const x = bindings(t)
  assert.deepEqual([x.b.seatOf('s'), x.b.sessionOf('tab:1')], [null, null])
  await x.b.ensure(member)
  await x.b.ensure({ ...member, sessionId:'thread' })
  await x.restart()
  assert.deepEqual([x.b.seatOf('s'), x.b.seatOf('thread'), x.b.sessionOf('tab:1'), x.b.sessionOf('tab:2')], ['tab:1','tab:2','s','thread'])
  x.rows[0].fault = 'terminal_gone'
  await x.b.ensure(member)
  assert.deepEqual([x.b.seatOf('s'), x.b.sessionOf('tab:3'), x.b.sessionOf('tab:1')], ['tab:3','s',null])
  // Session ids are unique in a real room; one that is not must not lead into somebody else's terminal.
  await x.b.ensure({ ...member, groupId:'another' })
  assert.equal(x.b.seatOf('s'), null)
})
