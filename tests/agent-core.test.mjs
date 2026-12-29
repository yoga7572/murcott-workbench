// The whole way through a real, disposable Core: the page's call, a CLI in a terminal, its hooks, the tab.
// The CLI is tests/agent-fixtures/fake-claude.mjs; nothing here starts the real one.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assemble } from '../core/rpc/assemble.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { open } from '../core/terminal/herdr.mjs'
import { STUCK, until } from './patience.mjs'

const here = p => fileURLToPath(new URL(p, import.meta.url))
const core = process.env.MURCOTT_HERDR_CORE

async function page(env, stateDir) {
  const host = createRpcHost(), parts = await assemble(host, { env, stateDir }), waiting = new Map()
  const line = host.connection({ sendBinary() {}, sendText(text) { const m = JSON.parse(text); waiting.get(m.id)?.(m) } })
  let last = 0
  const send = (method, params, stream, fn) => { const id = String(++last); waiting.set(id, fn); void line.onText(JSON.stringify({ id, method, params, stream })) }
  return { parts,
    call: (method, params) => new Promise((yes, no) => send(method, params, false, m => m.ok ? yes(m.result) : no(Object.assign(Error(m.error.message), m.error)))),
    listen: (method, params, fn) => send(method, params, true, m => fn(m.result)),
    close() { line.onClose(); parts.close() } }
}

test('real Core: an agent started from the page works, is done, survives the host and ends with its tab', { skip: !core, timeout: STUCK }, async t => {
  const crate = here('../shell/term'), bridge = process.env.MURCOTT_TERM_BIN || join(crate, 'target/debug/murcott-term')
  if (!process.env.MURCOTT_TERM_BIN) execFileSync('cargo', ['build', '--offline', '--quiet'], { cwd: crate, stdio: 'inherit' })
  const root = realpathSync(mkdtempSync('/tmp/mag-')) // short: the Core's socket lives in it
  for (const d of ['home', 'tmp', 'run', 'state', 'config', 'bin', 'work', 'host']) mkdirSync(join(root, d), { mode: 0o700 })
  const coreEnv = { HOME: root + '/home', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TMPDIR: root + '/tmp',
    HC_SESSION: 'a', XDG_RUNTIME_DIR: root + '/run', XDG_STATE_HOME: root + '/state', XDG_CONFIG_HOME: root + '/config' }
  const server = what => execFileSync(core, ['server', what], { env: coreEnv, cwd: root, stdio: 'ignore' })
  let p
  t.after(() => { try { p?.close() } finally { try { server('stop') } finally { rmSync(root, { recursive: true, force: true }) } } })
  server('start')
  const script = (file, text) => { writeFileSync(join(root, file), '#!/bin/sh\n' + text); chmodSync(join(root, file), 0o755); return join(root, file) }
  copyFileSync(here('./agent-fixtures/fake-claude.mjs'), join(root, 'bin/fixture.mjs'))
  const claude = script('bin/claude', `exec '${process.execPath}' '${join(root, 'bin/fixture.mjs')}' "$@"\n`)
  const shell = script('shell', `PATH="${root}/bin:$PATH"; export PATH; line=$2; [ $# -lt 4 ] || shift 3; eval "$line"\n`)
  const socket = join(root, 'run/herdr-core/a.sock'), env = { PATH: coreEnv.PATH, SHELL: shell, MURCOTT_CORE_SOCKET: socket, MURCOTT_TERM: bridge }
  const w = { worktree: 'id:r::' + root + '/work' }, ask = { ...w, agent: 'claude', launchAgent: 'claude', activate: false, select: true, navigation: 'caller' }

  p = await page(env, join(root, 'host'))
  assert.deepEqual(await p.call('preflight.detectAgents'), ['claude'])
  const { tab } = await p.call('session.tabs.createTerminal', ask), id = tab.parentTabId
  let frames = []
  const now = () => frames.at(-1)?.tabs.find(x => x.id === tab.id)?.agentStatus
  p.listen('session.tabs.subscribe', w, f => frames.push(f))
  const [seat] = p.parts.seats.seats(), terminal = open({ socket })
  // The Core calls a program settled ten seconds after its start; until then a seat is not idle.
  await until(async () => (await terminal.inspect(seat.handle)).idle === true && now()?.state === 'done', 'an agent that is ready')
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'work/argv-' + id + '.json'), 'utf8')), ['--settings', join(root, 'host/agent/hooks/seat-hooks.json')])
  t.diagnostic('while it started: ' + frames.map(f => f.tabs[0].agentStatus?.state ?? '-').join(' '))

  frames = []
  assert.equal((await p.call('terminal.send', { terminal: tab.terminal, text: 'hello', enter: true })).send.accepted, true)
  await until(() => frames.some(f => f.tabs[0].agentStatus?.state === 'working') && now()?.state === 'done', 'a turn')
  const states = frames.map(f => f.tabs[0].agentStatus?.state)
  t.diagnostic('one turn: ' + states.join(' '))
  assert.deepEqual([states[0], states.at(-1)], ['working', 'done'])
  assert.equal(now().paneKey, id + ':' + tab.leafId); assert.ok(now().providerSession.id)

  // A prompt given at the start: one argument, and no shell saw it.
  const prompt = '- "a" $(touch pwned) `touch pwned`'
  const second = (await p.call('session.tabs.createTerminal', { ...ask, agentPrompt: prompt })).tab
  const given = join(root, 'work/argv-' + second.parentTabId + '.json')
  await until(() => existsSync(given) && readFileSync(given, 'utf8').endsWith(']'))
  assert.deepEqual(JSON.parse(readFileSync(given, 'utf8')).slice(2), ['--', prompt])
  await until(() => frames.at(-1).tabs.find(x => x.id === second.id)?.agentStatus?.state === 'working')
  assert.equal(existsSync(join(root, 'work/pwned')), false)

  p.close(); p = await page(env, join(root, 'host'))
  const back = (await p.call('session.tabs.list', w)).tabs
  assert.deepEqual(back.map(x => [x.id, x.launchAgent]), [[tab.id, 'claude'], [second.id, 'claude']])
  assert.equal(back[0].agentStatus.providerSession.id, frames.at(-1).tabs[0].agentStatus.providerSession.id)
  assert.equal((await p.call('session.tabs.close', { ...w, tabId: tab.id })).closed, true)
  assert.equal((await terminal.inspect(seat.handle)).alive, false)
  await until(() => p.parts.seats.seats().length === 1, 'the seat of the closed tab to be settled')
  assert.equal(p.parts.seats.seats()[0].id, second.parentTabId)
  await assert.rejects(p.call('session.tabs.createTerminal', { ...ask, agent: 'codex', launchAgent: 'codex' }), { code: 'agent_not_installed' })
  await p.call('session.tabs.close', { ...w, tabId: second.id })
})

test('without a state folder the hook files are temporary and go with the host process', () => {
  const root = realpathSync(mkdtempSync('/tmp/mag-'))
  try {
    // No Core answers here, so the host does not come up; the folder was made before that was known.
    const code = `import { readdirSync } from 'node:fs'
      import { assemble } from ${JSON.stringify(new URL('../core/rpc/assemble.mjs', import.meta.url).href)}
      import { createRpcHost } from ${JSON.stringify(new URL('../core/rpc/host.mjs', import.meta.url).href)}
      await assemble(createRpcHost(), { env: { SHELL: '/usr/bin/false', MURCOTT_CORE_SOCKET: '${root}/none.sock', MURCOTT_TERM: '${root}/none' } })
        .then(() => process.exit(3), () => process.exit(readdirSync('${root}').length === 1 ? 7 : 4))`
    assert.throws(() => execFileSync(process.execPath, ['--input-type=module', '-e', code],
      { stdio: 'pipe', env: { ...process.env, TMPDIR: root } }), { status: 7 })
    assert.deepEqual(readdirSync(root), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
