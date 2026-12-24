import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findAgents } from '../core/agent/cli.mjs'
import { registerAgentRpc } from '../core/agent/rpc.mjs'
import { openTabBook } from '../core/pane/tabs.mjs'
import { RpcError } from '../core/rpc/host.mjs'
import { handTimer, until } from './patience.mjs'
import { world } from './agent-fixtures/world.mjs'

const w = { worktree: 'id:r::/w' }
// What the page sends (web-runtime-legacy-agent-create-params.ts).
const ask = { ...w, agent: 'claude', launchAgent: 'claude', viewMode: 'terminal', activate: false, select: true, navigation: 'caller' }

test('the terminal gets the CLI by its full path, our settings, the hook environment and the seat label', async t => {
  const x = await world(t), { tab } = await x.tabs.createTerminal(ask), id = tab.parentTabId
  const { argv, env, labels, cwd } = x.created[0], [file, flag, settings, ...rest] = argv
  assert.deepEqual([file, flag, rest, cwd], ['/opt/my tools/claude', '--settings', [], x.root])
  assert.deepEqual(env, { MURCOTT_SEAT: id, MURCOTT_HOOK_SPOOL: join(x.root, 'agent/spool') })
  assert.deepEqual(labels, { worktree: 'r::/w', parentTabId: id, leafId: tab.leafId, murcott_dispatch: id })
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(settings, 'utf8'))), ['hooks'])
  for (const dir of ['agent', 'agent/hooks', 'agent/spool']) assert.equal(statSync(join(x.root, dir)).mode & 0o777, 0o700, dir)
  assert.equal(tab.launchAgent, 'claude'); assert.equal('agentStatus' in tab, false)
  assert.deepEqual(x.agents.seats.seats().map(s => [s.id, s.hooks, s.handle]), [[id, true, { address: 't1', created: 1001, label: id }]])
  assert.equal((await x.tabs.createTerminal(ask)).tab.agentStatus, undefined)
  assert.equal(x.created[1].argv[2], settings); assert.notEqual(x.created[1].env.MURCOTT_SEAT, id)
})
test('a prompt is one argument after "--", whatever is in it', async t => {
  const x = await world(t), prompt = '--help $(touch /tmp/x) `id` "q" \'s\'\n; rm -rf /'
  await x.tabs.createTerminal({ ...ask, agentPrompt: '  ' + prompt + '\n' })
  assert.deepEqual(x.created[0].argv.slice(3), ['--', prompt])
  await x.tabs.createTerminal({ ...ask, agentPrompt: ' ' })
  assert.equal(x.created[1].argv.length, 3)
})
test('everything else about a launch is still refused, and so is an agent without the service', async t => {
  const x = await world(t), refused = { code: 'unsupported_terminal_launch' }
  for (const more of [{ command: 'claude' }, { env: { A: '1' } }, { launchConfig: {} }, { cwd: '/x' }, { shell: 'zsh' }, { launchToken: 'k' },
    { launchAgent: 'codex' }, { agentPrompt: 3 }, { agent: ['claude'] }]) await assert.rejects(x.tabs.createTerminal({ ...ask, ...more }), refused)
  for (const only of [{ launchAgent: 'claude' }, { agentPrompt: 'hi' }]) await assert.rejects(x.tabs.createTerminal({ ...w, ...only }), refused)
  const plain = await openTabBook({ path: ':memory:', terminals: { list: async () => [] } })
  t.after(() => plain.close())
  await assert.rejects(plain.createTerminal(ask), refused)
  assert.equal(x.created.length, 0)
})
test('a CLI that is not there is an error the page can show; looking again finds it', async t => {
  const x = await world(t, { installed: {} }), methods = {}
  registerAgentRpc({ method: (name, f) => { methods[name] = f } }, x.agents)
  await assert.rejects(x.tabs.createTerminal(ask), e => e instanceof RpcError && e.code === 'agent_not_installed' && /claude is not installed/.test(e.message))
  assert.deepEqual(await methods['preflight.detectAgents'](), [])
  assert.equal(x.created.length + x.agents.seats.seats().length + x.tabs.list(w).tabs.length + x.timer.lengths().length, 0)
  x.installed = { claude: '/c' }
  assert.deepEqual(await methods['preflight.refreshAgents'](), { agents: ['claude'] })
  assert.deepEqual(await methods['preflight.detectAgents'](), ['claude'])
  await x.tabs.createTerminal(ask); assert.equal(x.created[0].argv[0], '/c')
})
test('an agent asked for while the first shell is opening gets its own tab', async t => {
  const x = await world(t)
  const [shell, agent] = await Promise.all([x.tabs.createTerminal(w), x.tabs.createTerminal(ask)])
  assert.notEqual(shell.tab.id, agent.tab.id)
  assert.deepEqual([shell.tab.launchAgent, agent.tab.launchAgent], [undefined, 'claude'])
})
test('a change of state reaches the workspace once, and nothing is sent while nothing changes', async t => {
  const x = await world(t), { tab } = await x.tabs.createTerminal(ask), id = tab.parentTabId
  await x.tabs.createTerminal({ worktree: 'id:other' })
  const seen = [], all = [], others = []
  x.tabs.subscribe(w, e => seen.push(e)); x.tabs.subscribeAll(e => all.push(e)); x.tabs.subscribe({ worktree: 'other' }, e => others.push(e))
  const states = () => seen.splice(0).map(e => [e.type, e.tabs[0].agentStatus?.state])
  assert.deepEqual(states(), [['snapshot', undefined]])
  await x.round(); assert.deepEqual(states(), [], 'starting has no status')
  x.hook(id, 'SessionStart'); await x.round()
  const { agentStatus } = seen[0].tabs[0]
  assert.deepEqual([agentStatus.paneKey, agentStatus.tabId, agentStatus.worktreeId, agentStatus.terminalHandle, agentStatus.providerSession.id],
    [id + ':' + tab.leafId, id, 'r::/w', tab.terminal, 's-1'])
  assert.deepEqual(states(), [['updated', 'done']])
  for (let i = 0; i < 3; i++) await x.round()
  assert.deepEqual(states(), [])
  x.idle = false; x.hook(id, 'UserPromptSubmit', { prompt_id: 'p', prompt: 'hi' }); await x.round(); await x.round()
  assert.deepEqual(states(), [['updated', 'working']])
  // As the real backend does: blocked while the CLI shows its permission dialog, working again the
  // moment the person answers in the terminal. No hook reports the answer.
  x.status = 'blocked'; x.hook(id, 'PermissionRequest', { prompt_id: 'p', tool_name: 'Bash', tool_input: {} }); await x.round(); await x.round()
  assert.deepEqual(states(), [['updated', 'waiting']])
  x.status = null; await x.round(); await x.round()
  assert.deepEqual(states(), [['updated', 'working']], 'answered in the terminal')
  x.idle = true; x.hook(id, 'Stop', { prompt_id: 'p', last_assistant_message: 'ok' }); await x.round(); await x.round()
  assert.deepEqual(states(), [['updated', 'done']])
  assert.equal(all.length, 6); assert.equal(others.length, 1)
  assert.deepEqual(x.logged, [])
})
test('a closed tab: its seat is settled, no longer looked at, and the clock stops with the last one', async t => {
  const x = await world(t), a = (await x.tabs.createTerminal(ask)).tab, b = (await x.tabs.createTerminal(ask)).tab
  x.agents.seats.enqueue(a.parentTabId, 'never sent')
  await x.round()
  await x.tabs.closeTab({ ...w, tabId: a.id })
  await until(() => x.agents.seats.seats().length === 1)
  assert.deepEqual(x.agents.seats.outbox(a.parentTabId).map(r => r.status), ['cancelled'])
  x.inspected.length = 0; await x.round()
  assert.deepEqual(x.inspected, [b.parentTabId])
  await x.tabs.closeTerminal(b.terminal)
  await until(() => !x.agents.seats.seats().length)
  x.inspected.length = 0
  x.timer.ring(500); await until(() => !x.timer.lengths().length)
  assert.deepEqual(x.inspected, [])
})
test('after a restart tabs and seats are the same ones, and those whose terminal ended are gone from both', async t => {
  const x = await world(t), a = (await x.tabs.createTerminal(ask)).tab, b = (await x.tabs.createTerminal(ask)).tab
  x.hook(a.parentTabId, 'SessionStart'); await x.round()
  const before = x.tabs.list(w).tabs.find(tab => tab.id === a.id)
  x.close(); x.live.delete('t2@1002')
  x.hook(a.parentTabId, 'UserPromptSubmit', { prompt_id: 'p', prompt: 'while the host was away' }); x.idle = false
  await x.open()
  const place = ({ agentStatus, ...rest }) => rest
  assert.equal(before.agentStatus.state, 'done')
  assert.deepEqual(x.tabs.list(w).tabs.map(place), [{ ...place(before), isActive: true }])
  await until(() => x.agents.seats.seats().length === 1)
  assert.equal(x.agents.seats.seats()[0].id, a.parentTabId)
  if (x.timer.lengths().length) await x.round()
  assert.equal(x.tabs.list(w).tabs[0].agentStatus.state, 'working')
  assert.deepEqual(x.spool(), [])
  x.close(); x.inspected.length = 0; await x.open(); await x.round()
  assert.deepEqual(x.inspected, [a.parentTabId], 'a seat that was settled once is left alone')
  assert.equal(b.launchAgent, 'claude')
})

test('the person\'s shell is asked for the CLI: noise is skipped, our own variables stay out, silence is said', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-find-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'empty/claude'), { recursive: true }); mkdirSync(join(root, 'my bin'))
  const script = (name, text) => { const file = join(root, name); writeFileSync(file, '#!/bin/sh\n' + text); chmodSync(file, 0o755); return file }
  const claude = script('my bin/claude', 'exit 9\n')
  const shell = script('shell', `echo "welcome $1"; env > '${root}/env'; PATH="relative:${root}/empty:${root}/my bin:$PATH"; export PATH; eval "$2"; echo bye\n`)
  const env = { PATH: '/usr/bin:/bin', MURCOTT_HOST_TOKEN: 'secret', KEPT: 'yes' }
  assert.deepEqual(await findAgents({ env: { ...env, SHELL: shell }, after: handTimer().after }), { claude: { shell } })
  const given = readFileSync(join(root, 'env'), 'utf8')
  assert.match(given, /KEPT=yes/); assert.doesNotMatch(given, /secret/)
  const ask = (file, after = handTimer().after) => findAgents({ env: { ...env, SHELL: file }, after, timeoutMs: 7 })
  // A name of the person's own is as good as a file, and no name at all is "none".
  assert.deepEqual(Object.keys(await ask(script('named', 'claude() { :; }; eval "$2"\n'))), ['claude'])
  assert.deepEqual(await ask(script('bare', 'eval "$2"\n')), {})
  // A shell with another language is only asked for its PATH.
  mkdirSync(join(root, 'other'))
  assert.deepEqual(await ask(script('other/fish', `PATH="relative:${root}/empty:${root}/my bin"; eval "$2"\n`)), { claude })
  await assert.rejects(ask(script('none', 'exit 1\n')), { code: 'shell_silent', message: 'Your shell ended while it was starting.' })
  await assert.rejects(ask(join(root, 'missing')), { code: 'shell_silent', message: 'Your shell could not be started.' })
  // It hangs, with a child of its own; time is over when the test says so.
  const timer = handTimer(), pids = join(root, 'pids')
  const hung = assert.rejects(ask(script('hang', `sleep 600 & echo $$ $! > '${pids}'; wait\n`), timer.after), { code: 'shell_silent', message: /did not finish starting within/ })
  let started
  await until(() => { try { started = readFileSync(pids, 'utf8').trim().split(' ').map(Number); return started.length === 2 } catch { return false } })
  assert.equal(timer.ring(7), 1); await hung
  await until(() => started.every(pid => { try { process.kill(pid, 0); return false } catch { return true } }), 'the shell and its child to end')
})
