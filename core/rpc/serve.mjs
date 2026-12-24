import http from 'node:http'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { open, realpath, lstat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { resolve, join, extname } from 'node:path'

const LIMIT = 16 * 1024 * 1024
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const decodeText = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes)
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json'], ['.webmanifest', 'application/manifest+json'],
  ['.svg', 'image/svg+xml'], ['.png', 'image/png'], ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'], ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'], ['.woff', 'font/woff'], ['.woff2', 'font/woff2'],
  ['.wasm', 'application/wasm'], ['.txt', 'text/plain; charset=utf-8'],
  ['.map', 'application/json']
])
function frame(opcode, data) {
  const n = data.length
  const header = Buffer.alloc(n < 126 ? 2 : n <= 65535 ? 4 : 10)
  header[0] = 0x80 | opcode
  if (n < 126) header[1] = n
  else if (n <= 65535) { header[1] = 126; header.writeUInt16BE(n, 2) }
  else { header[1] = 127; header.writeBigUInt64BE(BigInt(n), 2) }
  return Buffer.concat([header, data])
}
function closePayload(code) {
  const payload = Buffer.alloc(2)
  payload.writeUInt16BE(code)
  return payload
}
function validClose(payload) {
  if (!payload.length) return true
  if (payload.length === 1) return false
  const code = payload.readUInt16BE()
  return ((code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
    (code >= 3000 && code <= 4999))
}

function attachSocket(socket, host, head) {
  let stopped = false, connection
  let messageOpcode = 0, messageLength = 0, messageBuffer = null
  const header = Buffer.alloc(14)
  let headerUsed = 0, headerNeed = 2, current = null

  function cleanup() {
    if (stopped) return false
    stopped = true
    current = null; messageBuffer = null
    connection?.onClose()
    return true
  }
  function finish(code, echo) {
    if (!cleanup()) return
    try { socket.end(frame(8, echo ?? closePayload(code))) } catch { socket.destroy() }
  }
  function send(opcode, data) {
    if (stopped || socket.destroyed) return
    if (data.length > LIMIT || socket.writableLength + data.length > 2 * LIMIT) {
      finish(1009)
      return
    }
    socket.write(frame(opcode, data))
  }

  connection = host.connection({
    sendText: text => send(1, Buffer.from(text, 'utf8')),
    sendBinary: bytes => send(2, Buffer.from(bytes)),
    close: () => finish(1011)
  })

  function openHeader() {
    const first = header[0], opcode = first & 15, fin = !!(first & 128)
    const size = header[1] & 127
    if ((first & 0x70) || !(header[1] & 128) || ![0, 1, 2, 8, 9, 10].includes(opcode)) return finish(1002)
    const control = opcode >= 8
    if (control && (!fin || size > 125)) return finish(1002)
    if (!control && (opcode === 0 ? !messageOpcode : !!messageOpcode)) return finish(1002)
    let length = size, maskAt = 2
    if (size === 126) {
      length = header.readUInt16BE(2); maskAt = 4
      if (length < 126) return finish(1002)
    } else if (size === 127) {
      const big = header.readBigUInt64BE(2); maskAt = 10
      if (big < 65536n || big >> 63n) return finish(1002)
      if (big > BigInt(LIMIT)) return finish(1009)
      length = Number(big)
    }
    if (!control && messageLength + length > LIMIT) return finish(1009)
    current = { opcode, fin, length, used: 0, mask: Buffer.from(header.subarray(maskAt, maskAt + 4)),
      data: Buffer.allocUnsafe(length) }
    headerUsed = 0; headerNeed = 2
  }

  function handleFrame({ opcode, fin, data, mask }) {
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3]
    if (opcode === 8) {
      if (!validClose(data)) return finish(1002)
      try { decodeText(data.subarray(2)) } catch { return finish(1007) }
      return finish(1000, data)
    }
    if (opcode === 9) return send(10, data)
    if (opcode === 10) return
    if (opcode) messageOpcode = opcode
    // Unfragmented messages require no intermediate copy. Fragmented messages
    // grow geometrically, bounding both data and per-fragment bookkeeping.
    let bytes
    if (opcode && fin) bytes = data
    else {
      const size = messageLength + data.length
      if (!messageBuffer || size > messageBuffer.length) {
        const next = Buffer.allocUnsafe(Math.min(LIMIT, Math.max(1024, size, (messageBuffer?.length ?? 0) * 2)))
        if (messageBuffer) messageBuffer.copy(next, 0, 0, messageLength)
        messageBuffer = next
      }
      data.copy(messageBuffer, messageLength)
      messageLength = size
      if (!fin) return
      bytes = messageBuffer.subarray(0, size)
    }
    const kind = messageOpcode
    messageOpcode = 0; messageLength = 0; messageBuffer = null
    if (kind === 1) {
      let text
      try { text = decodeText(bytes) } catch { return finish(1007) }
      Promise.resolve(connection.onText(text)).catch(() => finish(1011))
    } else {
      Promise.resolve(connection.onBinary(bytes)).catch(() => finish(1011))
    }
  }

  function consume(chunk) {
    let offset = 0
    while (!stopped && (offset < chunk.length || current?.length === 0)) {
      if (!current) {
        const take = Math.min(headerNeed - headerUsed, chunk.length - offset)
        chunk.copy(header, headerUsed, offset, offset + take)
        offset += take; headerUsed += take
        if (headerUsed < headerNeed) break
        if (headerNeed === 2) {
          const n = header[1] & 127
          headerNeed = 6 + (n === 126 ? 2 : n === 127 ? 8 : 0)
          if (!(header[1] & 128)) return finish(1002)
          continue
        }
        openHeader()
        if (stopped) break
      }
      const take = Math.min(current.length - current.used, chunk.length - offset)
      chunk.copy(current.data, current.used, offset, offset + take)
      current.used += take; offset += take
      if (current.used === current.length) {
        const completed = current
        current = null
        handleFrame(completed)
      }
    }
  }
  const receive = bytes => { try { consume(bytes) } catch { finish(1011) } }
  socket.on('data', receive)
  socket.on('error', () => { cleanup(); socket.destroy() })
  socket.once('close', cleanup)
  socket.once('end', () => { cleanup(); socket.end() })
  if (head.length) receive(head)
}

async function staticFile(root, req, res) {
  const answer = (status, headers = {}, body) => {
    res.writeHead(status, { 'X-Content-Type-Options': 'nosniff', ...headers }); res.end(body)
  }
  if (!['GET', 'HEAD'].includes(req.method)) return answer(405)
  const raw = req.url.split('?')[0]
  if (raw === '/rpc') return answer(401)
  if (!root) return answer(404)
  let pathname
  try { pathname = decodeURIComponent(raw) } catch { return answer(400) }
  if (!pathname.startsWith('/') || pathname.startsWith('//') || /[\\\x00]/.test(pathname)) return answer(400)
  const parts = pathname === '/' ? ['index.html'] : pathname.slice(1).split('/')
  if (parts.some(p => !p || p === '.' || p === '..')) return answer(403)
  try {
    let file = root
    // The configured static root is trusted; reject symlinks below it rather
    // than following links that may expose files outside the application.
    for (const [i, part] of parts.entries()) {
      file = join(file, part)
      const st = await lstat(file)
      if (st.isSymbolicLink() || (i < parts.length - 1 ? !st.isDirectory() : !st.isFile())) return answer(404)
    }
    const canonical = await realpath(file)
    if (canonical !== file) return answer(403)
    const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const st = await handle.stat()
      // A second name for the same file can live outside the root; the page's own files have one.
      if (!st.isFile() || st.nlink !== 1) return answer(404)
      const bytes = req.method === 'HEAD' ? undefined : await handle.readFile()
      answer(200, { 'Content-Type': contentTypes.get(extname(file).toLowerCase()) ?? 'application/octet-stream',
        'Content-Length': bytes?.length ?? st.size }, bytes)
    } finally { await handle.close() }
  } catch { answer(404) }
}

export async function serveRpc(host, { port = 0, token = randomBytes(32).toString('base64url'), staticDir } = {}) {
  if (typeof token !== 'string' || !token) throw new TypeError('nonempty token required')
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError('invalid port')
  const expectedToken = Buffer.from(token)
  const root = staticDir ? await realpath(resolve(staticDir)) : undefined
  const server = http.createServer((req, res) => {
    staticFile(root, req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() })
  })
  const sockets = new Set()
  server.on('connection', socket => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  let actualPort
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy())
    const refuse = () => socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    try {
      const raw = req.url.split('?')[0]
      const url = new URL(req.url, 'http://127.0.0.1')
      const values = url.searchParams.getAll('t')
      const supplied = Buffer.from(values[0] ?? '')
      const key = req.headers['sec-websocket-key']
      const upgrade = req.headers.upgrade
      const valid = raw === '/rpc' && values.length === 1 && supplied.length === expectedToken.length &&
        timingSafeEqual(supplied, expectedToken) &&
        req.headers.origin === 'http://127.0.0.1:' + actualPort &&
        req.method === 'GET' && typeof upgrade === 'string' && upgrade.toLowerCase() === 'websocket' &&
        req.headers.connection?.toLowerCase().split(',').some(v => v.trim() === 'upgrade') &&
        req.headers['sec-websocket-version'] === '13' && typeof key === 'string' &&
        /^[A-Za-z0-9+/]{22}==$/.test(key) && Buffer.from(key, 'base64').length === 16
      if (!valid) return refuse()
      const accept = createHash('sha1').update(key + GUID).digest('base64')
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n')
      attachSocket(socket, host, head)
    } catch { socket.destroy() }
  })
  await new Promise((yes, no) => {
    const failed = err => { server.off('listening', ready); no(err) }
    const ready = () => { server.off('error', failed); yes() }
    server.once('error', failed); server.once('listening', ready)
    server.listen(port, '127.0.0.1')
  })
  actualPort = server.address().port
  let closing
  return {
    port: actualPort,
    url: 'ws://127.0.0.1:' + actualPort + '/rpc?t=' + encodeURIComponent(token),
    close() {
      return closing ??= new Promise((done, reject) => {
        server.close(err => err ? reject(err) : done())
        for (const socket of sockets) socket.destroy()
      })
    }
  }
}
