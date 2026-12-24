import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { localServer, websocket, handshake, rawWebsocket, maskedFrame, getHttp, timeout } from './rpc-socket-fixture.mjs'

test('upgrade denies wrong/missing token, wrong Origin and wrong path independently', { timeout }, async t => {
  const { server, origin } = await localServer(t)
  for (const options of [
    { path: '/rpc?t=wrong' }, { path: '/rpc' }, { origin: 'http://127.0.0.1:1' },
    { path: '/other?t=local-test-token' }, { path: '/rpc?t=local-test-token&t=local-test-token' }
  ]) {
    const result = await handshake(server, options)
    if (result.socket) result.socket.destroy()
    assert.equal(result.status, 401)
  }
  const client = await websocket(t, server, origin)
  client.ask({ id: 'call', method: 'listItems' })
  assert.equal((await client.next()).ok, true)
  client.ws.close(); await client.closed
})

test('builtin client can call, receive stream/end and exchange binary; disconnect tears down', { timeout }, async t => {
  let teardownCount = 0, stopped
  const disconnected = new Promise(resolve => { stopped = resolve })
  const { server, origin } = await localServer(t, host => {
    host.method('echo', value => value)
    host.stream('finite', (_p, _ctx, emit) => { emit.result(1); emit.result(2); emit.end(); return () => teardownCount++ })
    host.stream('binary', (_p, ctx, emit) => {
      ctx.onBinary(bytes => emit.binary(bytes))
      emit.result('ready')
      return () => { teardownCount++; stopped() }
    })
  })
  const a = await websocket(t, server, origin)
  a.ask({ id: 'c', method: 'echo', params: { a: 1 } })
  assert.deepEqual((await a.next()).result, { a: 1 })
  a.ask({ id: 's', method: 'finite', stream: true })
  for (const value of [1, 2, { type: 'end' }]) assert.deepEqual((await a.next()).result, value)
  a.ask({ id: 'b', method: 'binary', stream: true })
  assert.equal((await a.next()).result, 'ready')
  a.ws.send(Uint8Array.of(0, 1, 255))
  assert.deepEqual(await a.next(), Buffer.from([0, 1, 255]))
  a.ws.close()
  await Promise.all([a.closed, disconnected])
  assert.equal(teardownCount, 2)
})

test('fragmented text with interleaved ping and extended frame lengths', { timeout }, async t => {
  const { server } = await localServer(t, host => host.method('echo', p => p))
  const client = await rawWebsocket(t, server)
  const payload = '甲'.repeat(25000)
  const query = Buffer.from(JSON.stringify({ id: 'long', method: 'echo', params: payload }))
  const frames = Buffer.concat([
    maskedFrame(1, query.subarray(0, 201), false),
    maskedFrame(9, 'ping'),
    maskedFrame(0, query.subarray(201), true)
  ])
  client.socket.write(frames.subarray(0, 1))
  client.socket.write(frames.subarray(1, 139))
  client.socket.write(frames.subarray(139))
  const pong = await client.next()
  assert.deepEqual(pong, { opcode: 10, data: Buffer.from('ping') })
  const reply = await client.next()
  assert.equal(reply.opcode, 1)
  assert.deepEqual(JSON.parse(reply.data), { id: 'long', ok: true, result: payload, _meta: { runtimeId: 'wire', source: 'real' } })
  client.socket.write(maskedFrame(8, Buffer.from([3, 232])))
  const close = await client.next()
  assert.deepEqual(close, { opcode: 8, data: Buffer.from([3, 232]) })
  client.socket.end(); await client.closed
})

test('over-limit input closes and a disconnected partial message never reaches handler', { timeout }, async t => {
  let called = 0, stopped
  const teardown = new Promise(resolve => { stopped = resolve })
  const { server } = await localServer(t, host => {
    host.method('echo', p => { called++; return p })
    host.stream('pending', (_p, _ctx, emit) => { emit.result('ready'); return stopped })
  })
  const a = await rawWebsocket(t, server)
  a.socket.write(maskedFrame(1, JSON.stringify({ id: 's', method: 'pending', stream: true })))
  assert.equal(JSON.parse((await a.next()).data).result, 'ready')
  a.socket.write(maskedFrame(1, '{"id":"late","method":"echo"', false))
  a.socket.destroy()
  await a.closed
  await teardown
  assert.equal(called, 0)

  const b = await rawWebsocket(t, server)
  // Declare a length just beyond the allowed limit. The server should reject
  // the header without allocating or waiting for the oversized payload.
  const head = Buffer.alloc(14)
  head[0] = 0x81; head[1] = 0xff
  head.writeBigUInt64BE(16n * 1024n * 1024n + 1n, 2)
  b.socket.write(head)
  const close = await b.next()
  assert.equal(close.opcode, 8)
  assert.equal(close.data.readUInt16BE(), 1009)
  b.socket.end(); await b.closed
  assert.equal(called, 0)
})

test('static root serves only regular files inside it with MIME and HEAD support', { timeout }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'rpc-static-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const staticDir = join(dir, 'public')
  mkdirSync(staticDir)
  writeFileSync(join(staticDir, 'index.html'), '<p>ready</p>')
  writeFileSync(join(staticDir, 'app.js'), 'export {}')
  writeFileSync(join(dir, 'outside.txt'), 'private fixture')
  symlinkSync(join(dir, 'outside.txt'), join(staticDir, 'link.txt'))
  linkSync(join(dir, 'outside.txt'), join(staticDir, 'hard.txt'))
  const { server } = await localServer(t, () => {}, { staticDir })
  assert.equal((await getHttp(server, '/')).body, '<p>ready</p>')
  const script = await getHttp(server, '/app.js', 'HEAD')
  assert.equal(script.status, 200)
  assert.match(script.headers['content-type'], /^text\/javascript/)
  assert.equal(script.body, '')
  for (const path of ['/../outside.txt', '/%2e%2e/outside.txt', '/link.txt', '/hard.txt']) {
    const response = await getHttp(server, path)
    assert.ok([403, 404].includes(response.status))
    assert.notEqual(response.body, 'private fixture')
  }
})
