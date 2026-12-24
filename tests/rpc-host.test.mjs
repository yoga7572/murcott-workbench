import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createRpcHost } from '../core/rpc/host.mjs'

const attach = host => {
  const texts = [], binaries = []
  const connection = host.connection({
    sendText: text => texts.push(JSON.parse(text)),
    sendBinary: bytes => binaries.push(Buffer.from(bytes)),
    close() {}
  })
  return { texts, binaries, connection, send: request => connection.onText(JSON.stringify(request)) }
}
const success = (id, result, source = 'real') =>
  ({ id, ok: true, result, _meta: { runtimeId: 'runtime', source } })

test('real method params and exact envelope; invalid messages ignored', async () => {
  const host = createRpcHost({ runtimeId: 'runtime' })
  host.method('status.get', async (params, ctx) => ({ params, id: ctx.id }))
  const c = attach(host)
  for (const bad of ['not JSON', 'null', '[]', '{}', '{"id":1,"method":"status.get"}', '{"id":"a"}']) {
    await c.connection.onText(bad)
  }
  await c.send({ id: 'a', method: 'status.get', params: [1] })
  assert.deepEqual(c.texts, [success('a', { params: [1], id: 'a' })])
})
test('a call the page may give up on (sent as a stream) gets the real method, not the recording', async () => {
  const host = createRpcHost({ runtimeId: 'runtime', tape: () => ({ events: [{ response: { ok: true, result: 'recorded' } }] }) })
  host.method('settings.getAgentLaunch', () => 'kept')
  const c = attach(host)
  await c.send({ id: 'a', method: 'settings.getAgentLaunch', stream: true })
  assert.deepEqual(c.texts, [success('a', 'kept')])
})
test('handler errors and unserializable results yield sanitized failure', async () => {
  const host = createRpcHost({ runtimeId: 'runtime' })
  host.method('boom', () => { throw new Error('/private/home/example.js\nsecret stack') })
  host.method('badResult', () => 5n)
  host.method('void', () => undefined)
  const c = attach(host)
  for (const method of ['boom', 'badResult', 'void']) await c.send({ id: method, method })
  for (const [i, id] of ['boom', 'badResult'].entries()) {
    assert.deepEqual(c.texts[i], { id, ok: false, error: { code: 'handler_error', message: 'Handler failed' }, _meta: { runtimeId: 'runtime' } })
  }
  assert.deepEqual(c.texts[2], success('void', null))
})
test('synchronously ended stream tears down once and ignores late events', async () => {
  const host = createRpcHost({ runtimeId: 'runtime' })
  let count = 0, later
  host.stream('jobs.subscribe', (_params, _ctx, emit) => {
    later = emit; emit.result(1); emit.result(2); emit.end()
    return () => count++
  })
  const c = attach(host)
  await c.send({ id: 's', method: 'jobs.subscribe', stream: true })
  later.result(3); c.connection.onClose()
  assert.deepEqual(c.texts, [success('s', 1), success('s', 2), success('s', { type: 'end' })])
  assert.equal(count, 1)
})
test('binary fanout, connection isolation, close during async registration', async () => {
  const host = createRpcHost({ runtimeId: 'runtime' })
  let release, retired = 0
  const pending = new Promise(resolve => { release = resolve })
  host.stream('term.subscribe', (_params, ctx, emit) => {
    ctx.onBinary(bytes => emit.binary(Buffer.concat([Buffer.from(ctx.id), bytes])))
    return () => retired++
  })
  host.stream('slow.subscribe', async () => { await pending; return () => retired++ })
  host.method('term.cancel', ({ id }, ctx) => ctx.endSubscription(id))
  const a = attach(host), b = attach(host)
  for (const id of ['1', '2']) await a.send({ id, method: 'term.subscribe', stream: true })
  await b.send({ id: '1', method: 'term.subscribe', stream: true })
  const waiting = a.send({ id: 'slow', method: 'slow.subscribe', stream: true })
  await a.connection.onBinary(Buffer.from('x'))
  assert.deepEqual(a.binaries.map(String), ['1x', '2x'])
  assert.deepEqual(b.binaries, [])
  await a.send({ id: 'cancel', method: 'term.cancel', params: { id: '1' } })
  assert.deepEqual(a.texts, [success('1', { type: 'end' }), success('cancel', true)])
  assert.equal(retired, 1)
  a.connection.onClose(); a.connection.onClose(); release(); await waiting
  assert.equal(retired, 3)
  await b.connection.onBinary(Buffer.from('y'))
  assert.deepEqual(b.binaries.map(String), ['1y'])
  b.connection.onClose()
  assert.equal(retired, 4)
})
test('closed connection aborts outstanding call and ignores a late result', async () => {
  const host = createRpcHost({ runtimeId: 'runtime' })
  let resolve, signal
  host.method('slow', (_params, ctx) => {
    signal = ctx.signal
    return new Promise(done => { resolve = done })
  })
  const c = attach(host)
  const work = c.send({ id: 'x', method: 'slow' })
  c.connection.onClose()
  assert.equal(signal.aborted, true)
  resolve(1); await work
  assert.deepEqual(c.texts, [])
})

test('call snapshot counts each method once per request and tracks selected source, including silent streams', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rpc-calls-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const demoDir = join(root, 'demo'), tapeDir = join(root, 'tape'), callsLog = join(root, 'calls.jsonl')
  mkdirSync(demoDir); mkdirSync(tapeDir)
  writeFileSync(join(demoDir, 'one.json'), '{"a.demo":{"result":false}}')
  writeFileSync(join(tapeDir, 'one.jsonl'), '{"k":"call","method":"b.tape","response":{"ok":true,"result":0}}')
  const host = createRpcHost({ runtimeId: 'runtime', demoDir, tapeDir, callsLog })
  assert.equal(readFileSync(callsLog, 'utf8'), '')
  const c = attach(host), b = attach(host)
  await c.send({ id: 'a', method: 'a.demo' })
  await b.send({ id: 'a', method: 'a.demo' })
  host.method('a.demo', () => true)
  await c.send({ id: 'b', method: 'a.demo' })
  await c.send({ id: 'c', method: 'b.tape' })
  await c.send({ id: 's', method: 'c.onChange' })
  await c.connection.onText('bad input')
  const want = [
    { method: 'a.demo', kind: 'call', count: 3, source: 'real' },
    { method: 'b.tape', kind: 'call', count: 1, source: 'tape' },
    { method: 'c.onChange', kind: 'stream', count: 1, source: 'default' }
  ]
  assert.deepEqual(host.calls(), want)
  assert.deepEqual(readFileSync(callsLog, 'utf8').trim().split('\n').map(JSON.parse), want)
  host.calls()[0].count = -1
  assert.deepEqual(host.calls(), want)
  c.connection.onClose(); b.connection.onClose()
  const broken = createRpcHost({ runtimeId: 'runtime', callsLog: root })
  const peer = attach(broken)
  await peer.send({ id: 'q', method: 'x.hasThing' })
  assert.deepEqual(peer.texts, [success('q', false, 'default')])
  assert.deepEqual(broken.calls(), [{ method: 'x.hasThing', kind: 'call', count: 1, source: 'default' }])
})
