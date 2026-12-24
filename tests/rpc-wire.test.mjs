import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localServer, websocket, timeout } from './rpc-socket-fixture.mjs'

// Contract v0: black-box assertions about the exchanged messages, not host
// implementation state, registry contents, or transport internals.
test('wire v0 exact call, failure, default and subscription end envelopes', { timeout }, async t => {
  const { server, origin } = await localServer(t, host => {
    host.method('status.get', params => ({ params: params ?? null }))
    host.method('bad', () => { throw Error('private path /tmp/example') })
    host.stream('jobs.subscribe', (_params, _ctx, emit) => { emit.result({ type: 'notice' }); emit.end() })
  })
  const client = await websocket(t, server, origin)
  for (const [request, expected] of [
    [{ id: 'r', method: 'status.get', params: 42 }, { id: 'r', ok: true, result: { params: 42 }, _meta: { runtimeId: 'wire', source: 'real' } }],
    [{ id: 'd', method: 'some.listThings' }, { id: 'd', ok: true, result: [], _meta: { runtimeId: 'wire', source: 'default' } }],
    [{ id: 'f', method: 'bad' }, { id: 'f', ok: false, error: { code: 'handler_error', message: 'Handler failed' }, _meta: { runtimeId: 'wire' } }]
  ]) {
    client.ask(request)
    assert.deepEqual(await client.next(), expected)
  }
  client.ask({ id: 's', method: 'jobs.subscribe', stream: true })
  assert.deepEqual(await client.next(), { id: 's', ok: true, result: { type: 'notice' }, _meta: { runtimeId: 'wire', source: 'real' } })
  assert.deepEqual(await client.next(), { id: 's', ok: true, result: { type: 'end' }, _meta: { runtimeId: 'wire', source: 'real' } })
  client.ws.close(); await client.closed
})
test('wire v0 silent default subscription, invalid JSON, and independent request IDs across connections', { timeout }, async t => {
  const { server, origin } = await localServer(t)
  const a = await websocket(t, server, origin), b = await websocket(t, server, origin)
  a.ask({ id: 'pending', method: 'onChange', stream: true })
  a.ws.send('not json')
  a.ws.send('{"method":"no-id"}')
  a.ask({ id: 'same', method: 'host.wsl.isAvailable' })
  b.ask({ id: 'same', method: 'getZoomLevel' })
  assert.deepEqual(await a.next(), { id: 'same', ok: true, result: false, _meta: { runtimeId: 'wire', source: 'default' } })
  assert.deepEqual(await b.next(), { id: 'same', ok: true, result: 0, _meta: { runtimeId: 'wire', source: 'default' } })
  a.ws.close(); b.ws.close(); await Promise.all([a.closed, b.closed])
})
