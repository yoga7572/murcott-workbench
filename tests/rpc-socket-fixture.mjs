// Local transport fixture. Every connection is explicitly to the test server.
import assert from 'node:assert/strict'
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { serveRpc } from '../core/rpc/serve.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'

export const timeout = 120_000
export async function localServer(t, setup = () => {}, options = {}) {
  const host = createRpcHost({ runtimeId: 'wire' })
  setup(host)
  const server = await serveRpc(host, { token: 'local-test-token', ...options })
  t.after(() => server.close())
  return { host, server, origin: 'http://127.0.0.1:' + server.port }
}
export function queue() {
  const items = [], waiters = []
  return {
    add(item) {
      if (waiters.length) waiters.shift().resolve(item)
      else items.push(item)
    },
    next() {
      if (items.length) return Promise.resolve(items.shift())
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
    },
    end(error) { for (const waiter of waiters.splice(0)) waiter.reject(error) }
  }
}
export async function websocket(t, server, origin) {
  const ws = new WebSocket(server.url, { headers: { origin } })
  ws.binaryType = 'arraybuffer'
  const messages = queue()
  const opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  const closed = new Promise(resolve => ws.addEventListener('close', resolve, { once: true }))
  ws.addEventListener('message', event => messages.add(typeof event.data === 'string' ? JSON.parse(event.data) : Buffer.from(event.data)))
  ws.addEventListener('close', () => messages.end(Error('socket closed')))
  t.after(() => { if (ws.readyState < WebSocket.CLOSING) ws.close() })
  await opened
  return { ws, next: messages.next, closed, ask: request => ws.send(JSON.stringify(request)) }
}
export function handshake(server, { path = new URL(server.url).pathname + new URL(server.url).search,
  origin = 'http://127.0.0.1:' + server.port } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({
      hostname: '127.0.0.1', port: server.port, path, agent: false,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': randomBytes(16).toString('base64'), Origin: origin }
    })
    req.on('upgrade', (res, socket, head) => resolve({ status: res.statusCode, socket, head }))
    req.on('response', res => { res.resume(); res.once('end', () => resolve({ status: res.statusCode })) })
    req.on('error', reject)
  })
}
export async function rawWebsocket(t, server) {
  const connected = await handshake(server)
  assert.equal(connected.status, 101)
  const { socket, head } = connected
  t.after(() => socket.destroy())
  const frames = queue(), closed = once(socket, 'close')
  socket.on('error', err => frames.end(err))
  socket.on('close', () => frames.end(Error('socket closed')))
  let buffered = Buffer.alloc(0)
  const read = data => {
    buffered = Buffer.concat([buffered, data])
    while (buffered.length >= 2) {
      const opcode = buffered[0] & 15, n = buffered[1] & 127
      const header = n < 126 ? 2 : n === 126 ? 4 : 10
      if (buffered.length < header) break
      const length = n < 126 ? n : n === 126 ? buffered.readUInt16BE(2) : Number(buffered.readBigUInt64BE(2))
      if (buffered.length < header + length) break
      assert.equal(buffered[1] & 128, 0)
      frames.add({ opcode, data: buffered.subarray(header, header + length) })
      buffered = buffered.subarray(header + length)
    }
  }
  socket.on('data', read)
  read(head)
  return { socket, next: frames.next, closed }
}
// The builtin client handles complete messages; this helper exercises framing
// cases its public API does not expose, on the test's own loopback server only.
export function maskedFrame(opcode, payload, fin = true) {
  const data = Buffer.from(payload), n = data.length
  const header = Buffer.alloc(n < 126 ? 6 : n <= 65535 ? 8 : 14)
  header[0] = (fin ? 128 : 0) | opcode
  header[1] = 128 | (n < 126 ? n : n <= 65535 ? 126 : 127)
  if (n >= 126 && n <= 65535) header.writeUInt16BE(n, 2)
  else if (n > 65535) header.writeBigUInt64BE(BigInt(n), 2)
  const mask = randomBytes(4)
  mask.copy(header, header.length - 4)
  for (let i = 0; i < n; i++) data[i] ^= mask[i & 3]
  return Buffer.concat([header, data])
}
export function getHttp(server, path, method = 'GET') {
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: '127.0.0.1', port: server.port, path, method, agent: false }, res => {
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }))
      res.on('error', reject)
    })
    r.on('error', reject); r.end()
  })
}
