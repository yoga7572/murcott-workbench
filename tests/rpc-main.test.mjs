import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { startHost } from '../core/rpc/main.mjs'
import { RpcError } from '../core/rpc/host.mjs'
import { websocket } from './rpc-socket-fixture.mjs'

const main = fileURLToPath(new URL('../core/rpc/main.mjs', import.meta.url))
// Other suites assert that nothing named murcott-* is left in the temporary directory.
function scratch(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'murcott-main-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['static', 'demo', 'tape', 'state']) mkdirSync(path.join(dir, name))
  writeFileSync(path.join(dir, 'static/index.html'), '<!doctype html>')
  return dir
}
async function client(t, started, token = 'main-test-token') {
  const server = { port: started.port, url: 'ws://127.0.0.1:' + started.port + '/rpc?t=' + token }
  return websocket(t, server, 'http://127.0.0.1:' + started.port)
}

test('replayed status names this run; an RpcError keeps its own code, but never unauthorized', async t => {
  const dir = scratch(t)
  writeFileSync(path.join(dir, 'demo/a.json'), JSON.stringify({ 'status.get': { result: { runtimeId: 'old', graphStatus: 'ready' } } }))
  const started = await startHost({
    token: 'main-test-token', staticDir: path.join(dir, 'static'), demoDir: path.join(dir, 'demo'),
    tapeDir: path.join(dir, 'tape'), runtimeId: 'this-run',
    register: host => host
      .method('seat.enqueue', () => { throw new RpcError('not_idle', 'Seat is busy') })
      .method('seat.secret', () => { throw new RpcError('unauthorized', 'no') })
  })
  t.after(() => started.close())
  const { ask, next } = await client(t, started)
  ask({ id: '1', method: 'status.get' })
  assert.deepEqual(await next(), { id: '1', ok: true,
    result: { runtimeId: 'this-run', graphStatus: 'ready' }, _meta: { runtimeId: 'this-run', source: 'demo' } })
  ask({ id: '2', method: 'seat.enqueue' })
  assert.deepEqual((await next()).error, { code: 'not_idle', message: 'Seat is busy' })
  ask({ id: '3', method: 'seat.secret' })
  assert.equal((await next()).error.code, 'handler_error')
})

test('the port is remembered across runs and given up only when it is taken', async t => {
  const dir = scratch(t)
  const options = { token: 'main-test-token', staticDir: path.join(dir, 'static'), demoDir: path.join(dir, 'demo'),
    tapeDir: path.join(dir, 'tape'), stateDir: path.join(dir, 'state') }
  const first = await startHost(options)
  assert.equal(readFileSync(path.join(dir, 'state/port'), 'utf8').trim(), String(first.port))
  await first.close()
  const second = await startHost(options)
  assert.equal(second.port, first.port)
  const third = await startHost(options) // the remembered port is busy now
  t.after(() => Promise.all([second.close(), third.close()]))
  assert.notEqual(third.port, second.port)
  assert.equal(readFileSync(path.join(dir, 'state/port'), 'utf8').trim(), String(third.port))
})

test('projects are real and kept unless the demo is asked for', async t => {
  const dir = scratch(t)
  writeFileSync(path.join(dir, 'demo/a.json'), JSON.stringify({ 'repo.list': { result: { repos: ['example'] } } }))
  const options = { token: 'main-test-token', staticDir: path.join(dir, 'static'), demoDir: path.join(dir, 'demo'),
    tapeDir: path.join(dir, 'tape'), stateDir: path.join(dir, 'state') }
  const shown = async demo => {
    const started = await startHost({ ...options, demo })
    t.after(() => started.close().catch(() => {}))
    const { ask, next } = await client(t, started)
    ask({ id: '1', method: 'repo.list' })
    const repos = await next()
    ask({ id: '2', method: 'runtime.clientEvents.subscribe', stream: true })
    const events = demo ? undefined : await next()
    return [repos.result.repos, repos._meta.source, events?.result.type]
  }
  assert.deepEqual(await shown(true), [['example'], 'demo', undefined])
  assert.equal(existsSync(path.join(dir, 'state/repo.sqlite')), false)
  assert.deepEqual(await shown(false), [[], 'real', 'ready'])
  assert.equal(existsSync(path.join(dir, 'state/repo.sqlite')), true)
})

test('as a process: prints its port once, serves the page, and leaves when standard input closes', async t => {
  const dir = scratch(t)
  const child = spawn(process.execPath, [main, '--static', path.join(dir, 'static'), '--calls', path.join(dir, 'calls.jsonl')],
    { env: { ...process.env, MURCOTT_HOST_TOKEN: 'main-test-token' }, stdio: ['pipe', 'pipe', 'inherit'] })
  t.after(() => child.kill())
  const [line] = await once(createInterface({ input: child.stdout }), 'line')
  const { port } = JSON.parse(line)
  const page = await fetch('http://127.0.0.1:' + port + '/')
  assert.equal(page.status, 200)
  const exited = once(child, 'exit')
  child.stdin.end()
  assert.deepEqual((await exited)[0], 0)
})

test('as a process: refuses to start without a token', async () => {
  const env = { ...process.env }
  delete env.MURCOTT_HOST_TOKEN
  const child = spawn(process.execPath, [main, '--static', '.'], { env, stdio: 'ignore' })
  assert.equal((await once(child, 'exit'))[0], 2)
})

test('a request about one of the user\'s projects is never answered from the example data', async t => {
  const dir = scratch(t)
  writeFileSync(path.join(dir, 'demo/a.json'), JSON.stringify({
    'examples.demoOnly': { result: { entries: ['from the example project'] } }, 'ui.get': { result: { theme: 'example' } } }))
  const started = await startHost({ token: 'main-test-token', staticDir: path.join(dir, 'static'),
    demoDir: path.join(dir, 'demo'), tapeDir: path.join(dir, 'tape') })
  t.after(() => started.close())
  const got = []
  const page = started.host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
  const ask = async (id, method, params) => { await page.onText(JSON.stringify({ id, method, params })); return got.find(r => r.id === id) }
  const repo = path.join(dir, 'project')
  mkdirSync(repo)
  execFileSync('git', ['init', '-q', repo])
  const added = await ask('1', 'repo.add', { path: repo, kind: 'git' })
  assert.equal(added.ok, true)
  const mine = await ask('2', 'examples.demoOnly', { worktree: `id:${added.result.repo.id}::${added.result.repo.path}`, relativePath: '' })
  assert.equal(mine._meta.source, 'default')
  assert.equal(mine.result, null)
  const other = await ask('3', 'examples.demoOnly', { worktree: 'id:example::/elsewhere' })
  assert.equal(other._meta.source, 'demo')
  assert.equal((await ask('4', 'ui.get'))._meta.source, 'demo')
})

test('with a state folder the host keeps bots and rooms: made, listed, housed, and the room\'s folder goes with the room', async t => {
  const dir = scratch(t), state = path.join(dir, 'state')
  const open = async () => {
    const started = await startHost({ token: 'main-test-token', staticDir: path.join(dir, 'static'),
      demoDir: path.join(dir, 'demo'), tapeDir: path.join(dir, 'tape'), stateDir: state })
    const got = []
    const page = started.host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
    let n = 0
    const ask = async (method, params) => {
      const id = 'q' + ++n
      await page.onText(JSON.stringify({ id, method, params }))
      const answer = got.find(r => r.id === id)
      assert.equal(answer.ok, true, method + ': ' + JSON.stringify(answer.error))
      assert.equal(answer._meta.source, 'real', method)
      return answer.result
    }
    return { started, ask }
  }
  let { started, ask } = await open()
  const { bot } = await ask('bots.create', { name: 'Aster', agent: 'claude' })
  const { group } = await ask('bots.groups.create', { name: 'Reading group', botIds: [bot.id] })
  const homes = (await ask('folderWorkspace.list')).folderWorkspaces
  assert.deepEqual(homes.map(h => h.id).sort(), [bot.folderWorkspaceId, group.folderWorkspaceId].sort())
  for (const home of homes) assert.ok(home.folderPath.startsWith(realpathSync(state)), 'homes are under the state folder')
  assert.equal((await ask('projectGroup.list')).groups.length, 1)
  // The page only offers to make a bot on a host that says it keeps bots.
  writeFileSync(path.join(dir, 'demo/status.json'), JSON.stringify({ 'status.get': { result: { capabilities: ['recorded.v1'] } } }))
  await started.close()

  ;({ started, ask } = await open())
  t.after(() => started.close())
  assert.deepEqual((await ask('bots.list')).bots.map(b => b.name), ['Aster'])
  {
    const got = []
    const page = started.host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
    await page.onText(JSON.stringify({ id: 's', method: 'status.get' }))
    assert.deepEqual(got.find(r => r.id === 's').result.capabilities, ['recorded.v1', 'bots.create.v1', 'bots.groups.v1'])
  }
  assert.deepEqual((await ask('bots.groups.list', {})).groups.map(g => g.name), ['Reading group'])
  await ask('bots.groups.delete', { groupId: group.id })
  assert.deepEqual((await ask('folderWorkspace.list')).folderWorkspaces.map(h => h.id), [bot.folderWorkspaceId])
})
