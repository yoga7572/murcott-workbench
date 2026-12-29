// The Murcott host as a process. The window starts it and talks to it over loopback only.
//   node core/rpc/main.mjs --static <dir> [--calls <file>] [--state <dir>] [--demo]
// Projects are the user's own; --demo leaves them out and shows the example ones instead.
// The token comes in MURCOTT_HOST_TOKEN. Prints one line, {"port":n}, once it listens.
// Exits when its standard input closes, so it never outlives the window that started it. Before it
// goes, by that or by a signal, it ends the git it started: a commit waiting for a hook would land later.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { assemble } from './assemble.mjs'
import { createRpcHost } from './host.mjs'
import { serveRpc } from './serve.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

// The page keeps theme, layout and open tabs per origin, and the origin includes the port. So the
// first run picks a free port and later runs ask for the same one; only when it is taken do we move.
function rememberedPort(stateDir) {
  if (!stateDir) return 0
  try {
    const port = Number(readFileSync(path.join(stateDir, 'port'), 'utf8').trim())
    return Number.isInteger(port) && port > 1023 && port < 65536 ? port : 0
  } catch { return 0 }
}
function rememberPort(stateDir, port) {
  if (!stateDir) return
  try {
    mkdirSync(stateDir, { recursive: true, mode: 0o700 })
    writeFileSync(path.join(stateDir, 'port'), port + '\n', { mode: 0o600 })
  } catch {
    // Losing the remembered port costs the page its local layout once; it is not worth failing over.
  }
}

export async function startHost({
  token, staticDir, callsLog, stateDir, demo = false,
  demoDir = path.join(here, 'demo'), tapeDir = path.join(here, 'tape'),
  runtimeId = randomUUID(), register = host => assemble(host, { stateDir, demo })
}) {
  const host = createRpcHost({
    runtimeId, demoDir, tapeDir, callsLog,
    // Recorded and hand-written answers carry the runtime id of the run they came from. The page
    // compares it with the id on every envelope, so replayed status has to name this run.
    // What this host can do is said by the parts it is really made of, added to the replayed answer.
    patch: (method, result) => method === 'status.get' && result && typeof result === 'object'
      ? { ...result, runtimeId, ...(parts?.capabilities?.length
          ? { capabilities: [...new Set([...(result.capabilities ?? []), ...parts.capabilities])] } : {}) } : result
  })
  if (stateDir) mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  let parts = null
  parts = await register(host)
  const wanted = rememberedPort(stateDir)
  let server
  try {
    server = await serveRpc(host, { port: wanted, token, staticDir })
  } catch (error) {
    if (!wanted || error?.code !== 'EADDRINUSE') { await parts?.close?.(); throw error }
    server = await serveRpc(host, { port: 0, token, staticDir })
  }
  if (server.port !== wanted) rememberPort(stateDir, server.port)
  return { host, port: server.port, runtimeId, parts, close: async () => { await server.close(); await parts?.close?.() } }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: {
    static: { type: 'string' }, calls: { type: 'string' }, state: { type: 'string' }, demo: { type: 'boolean' }
  } })
  const token = process.env.MURCOTT_HOST_TOKEN
  if (!token || !values.static) {
    console.error('murcott host: MURCOTT_HOST_TOKEN and --static are required')
    process.exit(2)
  }
  const started = await startHost({
    token, staticDir: path.resolve(values.static), callsLog: values.calls, demo: values.demo,
    stateDir: values.state ?? process.env.MURCOTT_HOST_STATE
  })
  for (const warning of started.host.warnings) console.error('murcott host: ' + JSON.stringify(warning))
  if (process.send && started.parts?.pages) {
    const { serveProjectPages } = await import('../project-links/window-pages.mjs')
    serveProjectPages(process, started.parts.pages)
  }
  let leaving = false
  const leave = () => {
    if (leaving) return
    leaving = true
    // What cannot be ended must not keep the host here.
    setTimeout(() => process.exit(0), 8000)
    Promise.resolve(started.parts?.stopGit?.()).catch(() => {}).finally(() => process.exit(0))
  }
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, leave)
  process.stdin.on('end', leave).on('error', leave).resume()
  console.log(JSON.stringify({ port: started.port }))
}
