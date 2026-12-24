// Stand-in for the Murcott host until core/rpc lands: connection contract v0, two answer layers
// (demo files, then defaults by name). Run: node dev-host.mjs --static <dir> [--calls <file>]
// The token comes in MURCOTT_HOST_TOKEN. Prints one line, {"port":n}, once it listens.
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const { WebSocketServer } = createRequire(path.join(repo, 'desktop/package.json'))('ws')

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
}

function loadDemo(dir) {
  const demo = {}
  for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
    if (name.endsWith('.json')) {
      Object.assign(demo, JSON.parse(readFileSync(path.join(dir, name), 'utf8')))
    }
  }
  return demo
}

/** Same rules as the page's own web-fallback-api.ts, applied to the last segment of the method. */
export function defaultResult(method) {
  const name = method.split('.').at(-1) ?? ''
  if (name.startsWith('is') || name.startsWith('has') || name === 'pathExists') return false
  if (name.startsWith('list') || name.startsWith('detect')) return []
  if (name.startsWith('preview')) return { found: false, diff: {}, unsupportedKeys: [] }
  if (name.startsWith('get') && name.endsWith('Status')) return []
  if (name === 'getZoomLevel' || name === 'declarePendingPaneSerializer') return 0
  return null
}

function sameToken(given, expected) {
  const digest = (value) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(given), digest(expected))
}

export async function startDevHost({
  token,
  staticDir,
  callsLog,
  port = 0,
  demo = loadDemo(path.join(repo, 'core/rpc/demo'))
}) {
  const runtimeId = `dev-${randomUUID()}`
  const calls = new Map()
  const count = (method, kind, source) => {
    const key = `${method}\0${kind}\0${source}`
    const row = calls.get(key) ?? { method, kind, count: 0, source }
    row.count += 1
    calls.set(key, row)
    if (callsLog) {
      const rows = [...calls.values()].sort((a, b) => a.method.localeCompare(b.method))
      writeFileSync(callsLog, rows.map((entry) => `${JSON.stringify(entry)}\n`).join(''))
    }
  }

  const answer = (send, { id, method, params, stream }) => {
    const entry = Object.hasOwn(demo, method) ? demo[method] : undefined
    const source = entry ? 'demo' : 'default'
    count(method, stream ? 'stream' : 'call', source)
    const reply = (result) =>
      send({ id, ok: true, result: result ?? null, _meta: { runtimeId, source } })
    if (stream) {
      for (const event of entry?.events ?? []) reply(event)
      if (entry?.end) reply({ type: 'end' })
      return
    }
    const byParams = entry?.byParams?.find((row) => isDeepStrictEqual(row.params, params))
    const result = structuredClone(entry ? (byParams ?? entry).result : defaultResult(method))
    if (method === 'status.get' && result) result.runtimeId = runtimeId
    reply(result)
  }

  const server = createServer(async (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname)
    const file = path.join(staticDir, pathname)
    try {
      if (!file.startsWith(path.resolve(staticDir) + path.sep)) throw new Error('outside')
      const body = await readFile(file)
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        'cache-control': 'no-store'
      })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const origin = `http://127.0.0.1:${server.address().port}`
    if (
      url.pathname !== '/rpc' ||
      req.headers.origin !== origin ||
      !sameToken(url.searchParams.get('t') ?? '', token)
    ) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const send = (frame) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(frame))
      ws.on('message', (data, isBinary) => {
        if (isBinary) return
        let request
        try {
          request = JSON.parse(data.toString())
        } catch {
          return
        }
        if (typeof request?.id !== 'string' || typeof request.method !== 'string') return
        answer(send, request)
      })
      sockets.emit('connection', ws, req)
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return {
    port: server.address().port,
    runtimeId,
    sockets,
    close: () =>
      new Promise((resolve) => {
        for (const ws of sockets.clients) ws.terminate()
        server.close(resolve)
        server.closeAllConnections()
      })
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { static: { type: 'string' }, calls: { type: 'string' } } })
  const token = process.env.MURCOTT_HOST_TOKEN
  if (!token || !values.static) {
    console.error('dev-host: MURCOTT_HOST_TOKEN and --static are required')
    process.exit(2)
  }
  const host = await startDevHost({
    token,
    staticDir: path.resolve(values.static),
    callsLog: values.calls
  })
  // The window holds our stdin open; when it goes away, however it goes away, so do we.
  process.stdin.on('end', () => process.exit(0)).resume()
  console.log(JSON.stringify({ port: host.port }))
}
