import test from 'node:test'
import assert from 'node:assert/strict'
import { Op, decodeFrame, encodeFrame, jsonFrame, readObject } from '../core/pane/frames.mjs'
import { createPaneStreams } from '../core/pane/streams.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import binary from './pane-fixtures/binary.json' with { type: 'json' }
import wire from './pane-fixtures/wire.json' with { type: 'json' }

async function rig(greeting = '') {
  const t = backend(), events = []
  t.greeting = greeting
  const { handle } = await t.create({ cwd: '/' })
  const s = createPaneStreams({ terminals: t, resolve: () => ({ handle, cwd: '/', ptyId: 'pty1', incarnationId: 'inc1' }),
    send: { text: v => events.push(v), binary: b => { const f = decodeFrame(b); assert.ok(!f.error); events.push(f) } } })
  return { t, events, s, handle,
    sub: (id = 1, capabilities = {}) => s.receive(jsonFrame(Op.Subscribe, 0, { terminal: handle, streamId: id, capabilities })),
    json: (op, p, id = 1) => s.receive(jsonFrame(op, id, p)),
    frame: (op, id = 1, data = '', flags = 0) => s.receive(encodeFrame({ opcode: op, streamId: id, payload: Buffer.from(data), flags })) }
}
function sameKinds(a, b) {
  assert.deepEqual(Object.keys(a).sort(), Object.keys(b).sort())
  for (const k in b) assert.equal(typeof a[k], typeof b[k], k)
}

test('subscribe → subscribed, empty SnapshotStart/End, then buffered backend repaint; declare only output Ack', async () => {
  const r = await rig('welcome')
  await r.sub(1, { ackOutput: 1, inputAck: 1 })
  const [sub, start, fresh, end, out] = r.events
  sameKinds(sub, wire[146].result)
  sameKinds(sub.launchResult, wire[146].result.launchResult)
  assert.deepEqual(sub.capabilities, { ackOutput: 1 })
  assert.equal(sub.inputLedgerId, '')
  const meta = readObject(start.payload)
  sameKinds(meta, readObject(decodeFrame(Buffer.from(binary.find(([line]) => line === 147)[1], 'base64')).payload))
  assert.equal(sub.type, 'subscribed'); assert.deepEqual([start.opcode, fresh.opcode, end.opcode, out.opcode], [2,3,4,1])
  assert.equal(fresh.payload.toString(), '\x1bc') // the page's terminal is made new before the backend repaints
  assert.equal(meta.seq, 0); assert.equal(out.seq, 7)
})

for (const parts of [[Buffer.from('ascii')], [Buffer.from('中😀')], [Buffer.from('A中😀').subarray(0,3), Buffer.from('A中😀').subarray(3)]]) {
  test('Output seq counts UTF-16 units and preserves split UTF-8: ' + parts.map(b => b.toString('hex')).join('/'), async () => {
    const r = await rig()
    await r.sub()
    const io = r.t.attached[0]
    parts.forEach(p => io.data(p))
    let text = ''
    for (const f of r.events.filter(f => f.opcode === Op.Output)) {
      text += f.payload.toString()
      assert.equal(f.seq, text.length)
    }
    assert.equal(text, Buffer.concat(parts).toString())
    assert.equal(io.credits.reduce((a,b) => a+b), Buffer.concat(parts).length)
  })
}

test('Ack delta counts payload bytes, not seq/header; release original bytes only at frame boundaries', async () => {
  const r = await rig()
  await r.sub(1, { ackOutput: 1 })
  const io = r.t.attached[0]
  io.data(Buffer.from([65, 0xe4])); io.data(Buffer.from([0xb8, 0xad, 0xff]))
  assert.deepEqual(io.credits, [])
  await r.json(Op.Ack, { bytes: 3 })
  assert.deepEqual(io.credits, [1])
  await r.json(Op.Ack, { bytes: 4 })
  assert.deepEqual(io.credits, [1, 4])
  await r.json(Op.Ack, { bytes: 99 })
  assert.deepEqual(io.credits, [1, 4])
})

test('user input and automatic replies are separate; both resize entry points acknowledge geometry', async () => {
  const r = await rig()
  await r.sub()
  const io = r.t.attached[0]
  await r.frame(Op.Input, 1, '字')
  await r.frame(Op.Input, 1, 'reply', 1)
  await r.s.write(r.handle, Buffer.from('!'))
  assert.deepEqual(io.writes.map(b => b.toString()), ['字','!'])
  assert.deepEqual(io.auto.map(b => b.toString()), ['reply'])
  await r.json(Op.Resize, { cols: 42, rows: 11 })
  await r.s.updateViewport(r.handle, { cols: 43, rows: 12 })
  assert.deepEqual(io.sizes, [[42,11],[43,12]])
  assert.deepEqual(r.events.filter(f => f.opcode === Op.Resized).map(f => readObject(f.payload)),
    [42,43].map((cols,i) => ({ cols, rows: 11+i, displayMode:'desktop',reason:'apply-layout',seq:i+1 })))
})

test('SnapshotRequest detaches, reattaches, echoes requestId, preserves output seq and fences old callbacks/ACKs', async () => {
  const r = await rig('😀')
  await r.sub(1, { ackOutput: 1 })
  const old = r.t.attached[0]
  await r.json(Op.SnapshotRequest, { requestId: 8, scrollbackRows: 100 })
  old.data(Buffer.from('stale'))
  const [, now] = r.t.attached
  assert.equal(old.detaches, 1)
  const tail = r.events.slice(-4)
  assert.deepEqual(tail.map(f => f.opcode), [2,3,4,1])
  assert.deepEqual([readObject(tail[0].payload).seq, readObject(tail[0].payload).requestId, tail[3].seq], [2,8,4])
  await r.json(Op.Ack, { bytes: 4 })
  assert.deepEqual(now.credits, [])
  await r.json(Op.Ack, { bytes: 4 })
  assert.deepEqual(now.credits, [4])
})

test('end reports exited; lost reports raw Error/unverifiable; unsubscribe and socket close detach without killing', async () => {
  const r = await rig()
  for (let i = 1; i <= 4; i++) await r.sub(i)
  const [a,b,c,d] = r.t.attached
  a.finish({ reason: 'ended', exitCode: 1 })
  b.finish({ reason: 'lost' })
  await r.frame(Op.Unsubscribe, 3)
  r.s.close(); await Promise.resolve()
  assert.equal(c.detaches, 1); assert.equal(d.detaches, 1)
  assert.deepEqual(r.t.killed, [])
  assert.deepEqual(r.events.filter(f => f.type === 'end').map(f => f.verdict), ['exited', 'unverifiable'])
  assert.equal(r.events.find(f => f.opcode === Op.Error).payload.toString(), 'terminal_connection_lost')
})

test('reusing streamId replaces only that attachment; malformed input ends one slot, siblings still work', async () => {
  const r = await rig()
  await r.sub(); await r.sub(2); await r.sub()
  const [old, other, current] = r.t.attached
  assert.equal(old.detaches, 1)
  old.finish({reason:'ended'}); old.data(Buffer.from('stale'))
  const b = encodeFrame({ opcode: Op.Input, streamId: 1 }); b[2] = 24
  await r.s.receive(b); await r.s.receive(Buffer.from([1,2])); await r.frame(Op.Input, 2, 'still here')
  assert.equal(current.detaches, 1)
  assert.equal(other.writes[0].toString(), 'still here')
  assert.equal(r.events.find(f => f.opcode === Op.Error).streamId, 1)
})

test('disconnect during asynchronous attach detaches its late result without emitting', async () => {
  const r = await rig()
  let release, entered
  const gate = new Promise(ok => { release = ok })
  const pending = new Promise(ok => { entered = ok })
  const attach = r.t.attach.bind(r.t)
  r.t.attach = async (...args) => { entered(); await gate; return attach(...args) }
  const work = r.sub(); await pending; r.s.close(); release(); await work
  assert.equal(r.t.attached[0].detaches, 1); assert.deepEqual(r.events, [])
})

test('echo backend initial welcome is ordinary Output after SnapshotEnd', async () => {
  const { createEchoTerminals } = await import('../core/pane/echo-terminals.mjs')
  const terminals=createEchoTerminals(), {handle}=await terminals.create({cwd:'/',cols:80,rows:24})
  const frames=[]
  const s=createPaneStreams({terminals,send:{text(){},binary:b=>frames.push(decodeFrame(b))}})
  await s.receive(jsonFrame(Op.Subscribe,0,{streamId:1,terminal:handle}))
  assert.deepEqual(frames.map(f=>f.opcode),[2,3,4,1])
  assert.match(frames.at(-1).payload.toString(),/echo terminal/)
  s.close(); await Promise.resolve(); assert.equal((await terminals.inspect(handle)).alive,true)
})

test('viewport is geometry only; unknown metadata cannot replace negotiated slot identity or accounting', async () => {
  const r = await rig()
  await r.s.receive(jsonFrame(Op.Subscribe, 0, {streamId: 7, terminal:r.handle, capabilities:{ackOutput:1},
    viewport:{cols:90, rows:30, id:9, seq:1000, acks:false, credit:null}}))
  assert.equal(r.events[0].streamId,7)
  const io=r.t.attached[0]
  io.data(Buffer.from('x'))
  assert.equal(r.events.at(-1).seq,1)
  assert.deepEqual(io.credits,[])
  await r.json(Op.Ack,{bytes:1},7)
  assert.deepEqual(io.credits,[1])
})

test('a terminal that is over is said by one name, not in the backend\'s own words; any other failure as it was', async () => {
  const refusal = kind => Object.assign(new Error('the Core refused (' + kind + '): t1 has finished'), { kind })
  for (const [kind, said] of [['finished', 'terminal_has_ended'], ['not_found', 'terminal_has_ended'], ['denied', refusal('denied').message]]) {
    const r = await rig()
    r.t.attach = async () => { throw refusal(kind) }
    await r.sub()
    assert.deepEqual(r.events.filter(e => e.type === 'error').map(e => e.message), [said])
    assert.equal(r.events.find(f => f.opcode === Op.Error).payload.toString(), said)
  }
})
