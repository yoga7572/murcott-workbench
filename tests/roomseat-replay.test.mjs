import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRoomSeats } from '../core/rooms/seats.mjs'

function source(t) {
  const root = mkdtempSync(join(tmpdir(),'seat-replay-')), db = join(root,'receipts.db')
  const rows = [], notify = new Set()
  const driver = { seats:() => [{id:'a'}, {id:'b'}],
    outbox:s => structuredClone(rows.filter(r => r.seatId === s)),
    subscribe:fn => { notify.add(fn); return () => notify.delete(fn) } }
  const open = () => createRoomSeats({db, driver, clock:() => 100})
  let bridge = open()
  t.after(async () => { try { await bridge.close() } finally { rmSync(root,{recursive:true,force:true}) } })
  const row = (fields = {}) => {
    const id = rows.length + 1
    const r = { seatId:'a', id, origin:{kind:'room'}, dedupeKey:'op' + id,
      status:'answered', reply:'first', followUps:[], ...fields }
    rows.push(r); return r
  }
  return {get b() { return bridge }, row, change(r) {
    for (const fn of notify) fn({type:'outbox',seatId:r.seatId,id:r.id})
  }, async restart() { await bridge.close(); bridge = open() } }
}

test('live facts map to stable room events; queued, manual and non-room facts are silent', async t => {
  const x = source(t), seen = []
  x.b.subscribe(e => seen.push(e))
  const answered = x.row({reply:null, followUps:[{at:100,text:'same'}, {at:100,text:'same'}]})
  x.change(answered)
  for (const status of ['failed','unknown','cancelled','queued','sent','sending'])
    x.change(x.row({status,reason:'because'}))
  x.change(x.row({origin:{kind:'other'}})); x.change(x.row({origin:null}))
  await x.b.replay(); await x.b.replay()
  assert.deepEqual(seen.map(e => [e.type,e.first,e.text,e.reason,e.outboxId,e.dedupeKey]), [
    ['reply',true,'',undefined,'1','op1'], ['reply',false,'same',undefined,'1','op1'],
    ['reply',false,'same',undefined,'1','op1'], ['failed',undefined,undefined,'because','2','op2'],
    ['unknown',undefined,undefined,'because','3','op3'], ['cancelled',undefined,undefined,undefined,'4','op4']])
  assert.equal(new Set(seen.map(e => e.eventId)).size,6)
  assert.ok(seen.every(e => typeof e.eventId === 'string' && e.eventId))
})

test('listener rejection blocks that row’s later events; another change retries without a replay call', async t => {
  const x = source(t), calls = [], refused = Promise.withResolvers(), finished = Promise.withResolvers()
  const r = x.row({followUps:[{at:1,text:'extra'}]})
  x.b.subscribe(async e => {
    calls.push(e)
    if (calls.length === 1) { refused.resolve(); throw Error('room busy') }
    if (e.text === 'extra') finished.resolve()
  })
  x.change(r); await refused.promise
  x.change(x.row({status:'queued',seatId:'b'}))
  await finished.promise; await x.b.replay()
  assert.deepEqual(calls.map(e => e.text), ['first','first','extra'])
  assert.deepEqual(calls[0], calls[1])
})

test('overlapping replays await the active listener, and only acknowledged events survive restart', async t => {
  const x = source(t), calls = [], started = Promise.withResolvers(), release = Promise.withResolvers()
  const r = x.row({followUps:[{at:1,text:'one'},{at:1,text:'two'}]})
  const off = x.b.subscribe(async e => {
    calls.push(e)
    if (e.first) { started.resolve(); await release.promise }
    if (e.text === 'one') throw Error('not committed')
  })
  const p = x.b.replay()
  await started.promise
  const q = x.b.replay()
  assert.equal(calls.length,1); release.resolve()
  await Promise.all([assert.rejects(p,/not committed/),assert.rejects(q,/not committed/)])
  off(); await x.restart()
  const retried = []
  x.b.subscribe(e => retried.push(e)); await x.b.replay()
  assert.deepEqual(calls.map(e => e.text), ['first','one','one'])
  assert.deepEqual(retried[0], calls[1]); assert.deepEqual(retried.map(e => e.text),['one','two'])
  r.followUps.push({at:1,text:'two'}); x.change(r)
  await x.b.replay()
  assert.notEqual(retried[1].eventId,retried[2].eventId)
  await x.restart()
  x.b.subscribe(() => assert.fail('already acknowledged')); await x.b.replay()
})
