import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { projectClaudeLauncher } from '../core/pane/project-claude.mjs'
import { registerPaneRpc } from '../core/pane/rpc.mjs'
import { world } from './agent-fixtures/world.mjs'

const nonce = now => now + '-' + randomBytes(16).toString('hex')
async function setup(t, options) {
  const w = await world(t, options)
  const key = 'test::' + w.root, places = [{ id: key, root: w.root }]
  const methods = new Map(), time = { now: Date.now() }
  const connect = () => registerPaneRpc({ method: (k, f) => methods.set(k, f), stream() {} }, {
    tabs: w.tabs, terminals: {},
    createAgent: projectClaudeLauncher({ tabs: w.tabs, places: () => places, clock: () => time.now })
  })
  connect()
  const request = { agent: 'claude', viewMode: 'terminal', presentation: 'background',
    worktree: 'id:' + key, clientOperationId: nonce(time.now) }
  const call = changes => methods.get('terminal.createAgentSession')({ ...request, ...changes })
  return { w, key, places, time, connect, call }
}

test('the project + menu launches one fresh Claude terminal, preserving the host settings and original shell', async t => {
  const { w, key, call } = await setup(t, {
    tabs: { launchDefaults: agent => ({ args: ['--model', 'fixture'], env: { FIXTURE_AGENT: agent } }) }
  })
  const shell = await w.tabs.createTerminal({ worktree: key })
  const [a, b] = await Promise.all([call(), call()])
  assert.equal(a.disposition, 'created')
  assert.equal(b.disposition, 'replayed')
  assert.deepEqual(a.terminal, b.terminal)
  assert.equal(a.terminal.paneKey, a.terminal.tabId + ':' + a.terminal.leafId)
  assert.notEqual(a.terminal.tabId, shell.tab.parentTabId)
  assert.equal(a.terminal.worktreeId, key)
  assert.equal(w.created.length, 2)
  const spec = w.created[1]
  assert.equal(spec.cwd, w.root)
  assert.equal(spec.env.FIXTURE_AGENT, 'claude')
  assert.equal(spec.env.MURCOTT_SEAT, a.terminal.tabId)
  assert.deepEqual(spec.argv.slice(-2), ['--model', 'fixture'])
  assert.equal(spec.argv.includes('--resume'), false)
  assert.equal((await call()).terminal.handle, a.terminal.handle)
  await w.tabs.closeTab({ worktree: key, tabId: a.terminal.tabId })
  await assert.rejects(call(), { code: 'no_connected_pty' })
  assert.equal(w.created.length, 2)
})

test('only an empty terminal request for a registered project can start Claude', async t => {
  const { w, call, places } = await setup(t)
  for (const changes of [{ agent: 'codex' }, { viewMode: 'chat' }, { presentation: 'foreground' },
    { command: 'ignored' }, { prompt: 'ignored' }, { startupCwd: w.root }, { env: {} }, { accountEnv: {} },
    { agentArgs: 'ignored' }, { sessionOptions: {} }, { trustWorktreeId: 'ignored' },
    { providerSession: { id: 'ignored' } }, { launchPreferences: { model: 'ignored' } }])
    await assert.rejects(call(changes), { code: 'unsupported_terminal_launch' })
  await assert.rejects(call({ worktree: w.root }), { code: 'invalid_worktree' })
  places[0].root = join(w.root, 'missing')
  await assert.rejects(call(), { code: 'invalid_worktree' })
  assert.equal(w.created.length, 0)
})

test('removing a project during launch prevents terminal creation', async t => {
  const { w, call, places } = await setup(t)
  const pending = call()
  places.length = 0
  await assert.rejects(pending, { code: 'invalid_worktree' })
  assert.equal(w.created.length, 0)
})

test('a retry cannot open a second terminal for another project or on a new host', async t => {
  const { w, call, time, connect, places } = await setup(t)
  for (const id of ['', 'invalid', nonce(time.now - 1), nonce(time.now + 1)])
    await assert.rejects(call({ clientOperationId: id }), { code: 'agent_session_operation_invalid' })
  await call()
  places.push({ id: 'other', root: w.root })
  await assert.rejects(call({ worktree: 'other' }), { code: 'agent_session_operation_conflict' })
  time.now += 100
  connect()
  await assert.rejects(call(), { code: 'agent_session_operation_invalid' })
  assert.equal(w.created.length, 1)
  const clientOperationId = nonce(time.now)
  await call({ clientOperationId })
  time.now += 120_001
  await assert.rejects(call({ clientOperationId }), { code: 'agent_session_operation_invalid' })
  assert.equal(w.created.length, 2)
})

test('missing Claude does not fall back to a shell', async t => {
  const { w, call } = await setup(t, { installed: {} })
  await assert.rejects(call(), { code: 'agent_not_installed' })
  assert.equal(w.created.length, 0)
})
