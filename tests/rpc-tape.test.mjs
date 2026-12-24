import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRpcHost } from '../core/rpc/host.mjs'

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rpc-fixture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const demoDir = join(dir, 'demo'), tapeDir = join(dir, 'tape')
  mkdirSync(demoDir); mkdirSync(tapeDir)
  const demo = (name, obj) => writeFileSync(join(demoDir, name), typeof obj === 'string' ? obj : JSON.stringify(obj))
  const tape = (name, rows) => writeFileSync(join(tapeDir, name), rows.map(row => typeof row === 'string' ? row : JSON.stringify(row)).join('\n'))
  return { demoDir, tapeDir, demo, tape, dir }
}
const call = (method, params, result) => ({ k: 'call', method, params, response: { ok: true, result } })
function connect(host) {
  const seen = []
  const c = host.connection({ sendText: s => seen.push(JSON.parse(s)), sendBinary: b => seen.push(Buffer.from(b)), close() {} })
  return { seen, c, ask: (id, method, params, stream) => c.onText(JSON.stringify({ id, method, params, stream })) }
}
const ok = (id, result, source) => ({ id, ok: true, result, _meta: { runtimeId: 'r', source } })

test('four layers, nested key sorting, exact vs latest, absence distinct from null', async t => {
  const f = fixture(t)
  f.demo('example.json', {
    'a.get': { result: 'demo', byParams: [{ params: { b: 2, a: { y: 1, x: 3 } }, result: 'special' }] },
    'a.real': { result: 'ignored' }
  })
  f.tape('a.jsonl', [
    call('a.get', {}, 'shadowed'), call('a.real', {}, 'shadowed'),
    call('b.get', { b: 2, a: [1, { y: 4, x: 5 }] }, 10),
    call('b.get', undefined, 11), call('b.get', null, 12)
  ])
  f.tape('z.jsonl', [call('b.get', { last: 1 }, 13)])
  const host = createRpcHost({ runtimeId: 'r', ...f }).method('a.real', () => 'actual')
  const c = connect(host)
  const inputs = [
    ['1', 'a.real', {}], ['2', 'a.get', { a: { x: 3, y: 1 }, b: 2 }],
    ['3', 'a.get', null], ['4', 'b.get', { a: [1, { x: 5, y: 4 }], b: 2 }],
    ['5', 'b.get'], ['6', 'b.get', null], ['7', 'b.get', {}], ['8', 'x.listAll']
  ]
  for (const req of inputs) await c.ask(...req)
  assert.deepEqual(c.seen, [
    ok('1', 'actual', 'real'), ok('2', 'special', 'demo'), ok('3', 'demo', 'demo'),
    ok('4', 10, 'tape'), ok('5', 11, 'tape'), ok('6', 12, 'tape'), ok('7', 13, 'tape'), ok('8', [], 'default')
  ])
})
test('broken fixture rows warn, sequential events/binary/end, unfinished stream stays open', async t => {
  const f = fixture(t)
  f.demo('bad.json', '{broken')
  f.demo('events.json', { 'demo.events': { events: [1, 2], end: true } })
  f.tape('a.jsonl', [
    { k: 'sub', sid: 1, method: 'tape.stream' },
    '{not json',
    { k: 'sub-event', sid: 1, response: { ok: true, result: 'first' } },
    { k: 'sub-binary', sid: 1, b64: 'AAE=' },
    { k: 'sub-end', sid: 1 },
    { k: 'sub', sid: 2, method: 'tape.open' },
    { k: 'sub-event', sid: 2, response: { ok: true, result: 'open' } }
  ])
  const host = createRpcHost({ runtimeId: 'r', ...f })
  assert.equal(host.warnings.length, 2)
  assert.deepEqual(host.warnings.map(w => [w.file, w.line]), [['bad.json', undefined], ['a.jsonl', 2]])
  const c = connect(host)
  await c.ask('d', 'demo.events', undefined, true)
  await c.ask('s', 'tape.stream', undefined, true)
  await c.ask('o', 'tape.open', undefined, true)
  assert.deepEqual(c.seen, [
    ok('d', 1, 'demo'), ok('d', 2, 'demo'), ok('d', { type: 'end' }, 'demo'),
    ok('s', 'first', 'tape'), Buffer.from([0, 1]), ok('s', { type: 'end' }, 'tape'), ok('o', 'open', 'tape')
  ])
  c.c.onClose()
})
test('missing/empty dirs have no warnings and recorded failure has a failure envelope', async t => {
  const f = fixture(t)
  const empty = createRpcHost({ demoDir: join(f.dir, 'absent'), tapeDir: f.tapeDir })
  assert.deepEqual(empty.warnings, [])
  f.tape('failure.jsonl', [
    { k: 'call', method: 'error', response: { ok: false, error: { code: 'missing', message: 'Not found' }, id: 'recorded' } }
  ])
  const c = connect(createRpcHost({ runtimeId: 'r', ...f }))
  await c.ask('new', 'error')
  assert.deepEqual(c.seen, [{ id: 'new', ok: false, error: { code: 'missing', message: 'Not found' }, _meta: { runtimeId: 'r' } }])
})
