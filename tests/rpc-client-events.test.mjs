import test from 'node:test'
import assert from 'node:assert/strict'
import { createRpcHost } from '../core/rpc/host.mjs'
import { createClientEvents } from '../core/rpc/client-events.mjs'

function page(host) {
  const got = []
  const connection = host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
  return { got, connection }
}

test('a page that subscribes hears ready first, then every event, as real answers', async () => {
  const events = createClientEvents(), host = createRpcHost({ runtimeId: 'r' })
  events.register(host)
  const a = page(host)
  await a.connection.onText(JSON.stringify({ id: 's1', method: 'runtime.clientEvents.subscribe', params: {}, stream: true }))
  assert.equal(a.got[0].result.type, 'ready')
  assert.match(a.got[0].result.subscriptionId, /^runtime-client-events-/)
  assert.equal(a.got[0]._meta.source, 'real')
  events.emit({ type: 'botsChanged', groupIds: ['g1'] })
  assert.deepEqual(a.got[1].result, { type: 'botsChanged', groupIds: ['g1'] })
  assert.equal(a.got[1].id, 's1')
})

test('a page that left is forgotten and does not stop the others from hearing', async () => {
  const events = createClientEvents(), host = createRpcHost({ runtimeId: 'r' })
  events.register(host)
  const a = page(host), b = page(host)
  for (const p of [a, b]) {
    await p.connection.onText(JSON.stringify({ id: 's', method: 'runtime.clientEvents.subscribe', stream: true }))
  }
  assert.equal(events.listeners, 2)
  a.connection.onClose()
  assert.equal(events.listeners, 1)
  events.emit({ type: 'reposChanged' })
  assert.equal(a.got.length, 1)
  assert.deepEqual(b.got[1].result, { type: 'reposChanged' })
  assert.throws(() => events.emit({}), /type/)
})
