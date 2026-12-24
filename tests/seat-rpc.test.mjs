import test from 'node:test'
import assert from 'node:assert/strict'
import { registerSeatRpc } from '../core/seat/rpc.mjs'
import { fixture } from './seat-fixtures/driver.mjs'

function host(driver) {
  const methods = new Map(), streams = new Map()
  registerSeatRpc({ method:(name,fn) => methods.set(name,fn), stream:(name,fn) => streams.set(name,fn) }, driver)
  return { methods, streams, call:(name, params) => methods.get(name)(params,{}) }
}
test('five host calls retain origin, dedupe, cancellation and resume; stream teardown stops notifications', async t => {
  const x = fixture(t,false), h = host(x.d), events = []
  assert.deepEqual([...h.methods.keys()].sort(), ['seat.cancel','seat.enqueue','seat.list','seat.outbox','seat.resume'])
  assert.deepEqual([...h.streams.keys()], ['seat.events'])
  const off = h.streams.get('seat.events')({}, {}, { result:e => events.push(e) })
  const p = { seatId:'a', body:'requested by owner', origin:{ room:'room' }, dedupeKey:'one' }
  const row = await h.call('seat.enqueue',p)
  const afterInsert = events.length
  assert.equal(row.id,(await h.call('seat.enqueue',p)).id); assert.equal(events.length, afterInsert)
  assert.deepEqual(await h.call('seat.outbox',{seatId:'a'}),[row])
  assert.deepEqual(row.origin,p.origin); assert.equal((await h.call('seat.list'))[0].id,'a')
  assert.equal(await h.call('seat.cancel',{id:row.id}),true)
  assert.equal(await h.call('seat.cancel',{id:row.id}),false)
  assert.ok(events.some(e => e.type === 'outbox' && e.id === row.id && e.seatId === 'a'))
  x.states.get('a').alive = false; await x.tick()
  assert.equal((await h.call('seat.list'))[0].state,'stuck')
  assert.equal((await h.call('seat.resume',{seatId:'a'})).fault,null)
  assert.ok(events.some(e => e.type === 'seat' && e.seatId === 'a'))
  off(); off(); const count = events.length
  await h.call('seat.enqueue',{ seatId:'a', body:'later' }); assert.equal(events.length,count)
  assert.deepEqual(x.sent,[])
})
test('invalid calls cannot create a seat or paste into a terminal', async t => {
  const x = fixture(t,false), h = host(x.d)
  for (const [name,params] of [['seat.enqueue',{ seatId:'missing',body:'x' }],['seat.enqueue',{ seatId:'a',body:' ' }],
    ['seat.cancel',{ id:'1' }],['seat.outbox',{}],['seat.resume',{ seatId:'missing' }]]) {
    await assert.rejects(h.call(name,params))
  }
  assert.deepEqual(x.rows(),[]); assert.deepEqual(x.sent,[])
})
