import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openSeatStore } from '../core/seat/store.mjs'

const binding = id => ({ id, handle:{ address:'t1', created:1, label:id }, hooks:true })
test('caller names the database; per-seat FIFO, dedupe and receipts survive reopening', t => {
  const root = mkdtempSync(join(tmpdir(),'seat-db-')), path = join(root,'private.db')
  t.after(() => rmSync(root, { recursive:true, force:true }))
  let s = openSeatStore(path)
  for (const id of ['a','b']) s.addSeat(binding(id), 0)
  const opts = { origin:{ room:2 }, dedupeKey:'once' }
  const row = s.enqueue('a','first',opts,0)
  assert.deepEqual(s.enqueue('a','first',opts,1), row)
  assert.throws(() => s.enqueue('a','changed',opts,2), /dedupe key conflict/)
  const second = s.enqueue('a','second',{},3)
  assert.notEqual(s.enqueue('b','first',opts,0).id, row.id)
  const r = { seat:'a', at:5, event:{ session_id:'ss', hook_event_name:'SessionStart' } }
  s.record('01.json', r, 'session')
  s.close(); s = openSeatStore(path); t.after(() => s.close())
  assert.deepEqual(s.outbox('a'), [row, second])
  assert.deepEqual(s.next('a'), row); assert.deepEqual(s.seat('a').handle, binding('a').handle)
  assert.deepEqual(s.events('a')[0].payload, r.event); assert.equal(s.hasFile('01.json'), true)
  assert.throws(() => s.record('01.json', r, 'session'), /UNIQUE/)
})
test('memory database enforces one in flight; rollback, queued-only cancellation and recovery', t => {
  const s = openSeatStore(':memory:'); t.after(() => s.close()); s.addSeat(binding('a'), 0)
  assert.throws(() => s.addSeat({ ...binding('a'), id:'alias' }, 1), /already bound/)
  const enqueue = () => s.enqueue('a','same body',{},0)
  const a = enqueue(), b = enqueue(), c = enqueue()
  assert.ok(s.cancel(c.id, 1)); assert.equal(s.cancel(c.id, 2), false)
  s.updateItem(a.id, { status:'sending' })
  assert.throws(() => s.updateItem(b.id, { status:'sent' }), /UNIQUE/)
  assert.equal(s.cancel(a.id, 2), false)
  assert.throws(() => s.transaction(() => { s.updateItem(a.id,{ status:'sent' }); throw Error('rollback') }), /rollback/)
  assert.equal(s.active('a').status, 'sending')
  assert.equal(s.recoverSending(8), 1); assert.equal(s.item(a.id).status, 'unknown')
  assert.equal(s.seat('a').fault, 'interrupted_send'); assert.equal(s.next('a').id, b.id)
  assert.equal(s.recoverSending(9), 0)
  assert.throws(() => s.updateItem(a.id, { status:'queued_anyway' }), /CHECK/)
})
