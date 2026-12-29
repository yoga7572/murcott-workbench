// Split panes and "is something running" against a real, disposable Core with nothing of the user's environment.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assemble } from '../core/rpc/assemble.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { STUCK, until } from './patience.mjs'

const here = p => fileURLToPath(new URL(p, import.meta.url))
const core = process.env.MURCOTT_HERDR_CORE

async function page(env, stateDir) {
  const host = createRpcHost(), parts = await assemble(host, { env, stateDir }), waiting = new Map()
  const line = host.connection({ sendBinary() {}, sendText(text) { const m = JSON.parse(text); waiting.get(m.id)?.(m) } })
  let last = 0
  return {
    call: (method, params) => new Promise((yes, no) => {
      const id = String(++last)
      waiting.set(id, m => m.ok ? yes(m.result) : no(Object.assign(Error(m.error.message), m.error)))
      void line.onText(JSON.stringify({ id, method, params }))
    }),
    close() { line.onClose(); parts.close() } }
}

test('real Core: split right and below, ask what runs, restart the host, close one', { skip: !core, timeout: STUCK }, async t => {
  const crate = here('../shell/term'), bridge = process.env.MURCOTT_TERM_BIN || join(crate, 'target/debug/murcott-term')
  if (!process.env.MURCOTT_TERM_BIN) execFileSync('cargo', ['build', '--offline', '--quiet'], { cwd: crate, stdio: 'inherit' })
  const root = realpathSync(mkdtempSync('/tmp/mps-')) // short: the Core's socket lives in it
  for (const d of ['home', 'tmp', 'run', 'state', 'config', 'bin', 'work', 'work/deep', 'host']) mkdirSync(join(root, d), { mode: 0o700 })
  const coreEnv = { HOME: root + '/home', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TMPDIR: root + '/tmp',
    HC_SESSION: 'p', XDG_RUNTIME_DIR: root + '/run', XDG_STATE_HOME: root + '/state', XDG_CONFIG_HOME: root + '/config' }
  const server = what => execFileSync(core, ['server', what], { env: coreEnv, cwd: root, stdio: 'ignore' })
  const had = process.env.SHELL
  let p
  t.after(() => {
    if (had === undefined) delete process.env.SHELL; else process.env.SHELL = had
    try { p?.close() } finally { try { server('stop') } finally { rmSync(root, { recursive: true, force: true }) } }
  })
  server('start')
  process.env.SHELL = '/bin/sh' // the shell plain terminals get
  const script = (file, text) => { writeFileSync(join(root, file), '#!/bin/sh\n' + text); chmodSync(join(root, file), 0o755); return join(root, file) }
  copyFileSync(here('./agent-fixtures/fake-claude.mjs'), join(root, 'bin/fixture.mjs'))
  script('bin/claude', `exec '${process.execPath}' '${join(root, 'bin/fixture.mjs')}' "$@"\n`)
  const shell = script('shell', `PATH="${root}/bin:$PATH"; export PATH; line=$2; [ $# -lt 4 ] || shift 3; eval "$line"\n`)
  const env = { PATH: coreEnv.PATH, SHELL: shell, MURCOTT_CORE_SOCKET: join(root, 'run/herdr-core/p.sock'), MURCOTT_TERM: bridge }
  const w = { worktree: 'id:r::' + root + '/work' }
  p = await page(env, join(root, 'host'))
  const work = async terminal => (await p.call('terminal.inspectProcess', { terminal, scanChildProcesses: true })).process
  const type = (terminal, text) => p.call('terminal.send', { terminal, text, enter: true })

  const { tab } = await p.call('session.tabs.createTerminal', w)
  await until(async () => (await work(tab.terminal)).childProcessEvidence === 'no-children', 'an idle shell')
  await type(tab.terminal, 'cd deep; sleep 600')
  await until(async () => (await work(tab.terminal)).foregroundProcess === 'sleep', 'the program in front')
  assert.equal((await work(tab.terminal)).childProcessEvidence, 'children')

  const { split: right } = await p.call('terminal.split', { terminal: tab.terminal, direction: 'vertical' })
  const { split: below } = await p.call('terminal.split', { terminal: right.handle, direction: 'horizontal' })
  await until(async () => (await work(right.handle)).childProcessEvidence === 'no-children', 'an idle shell beside it')
  await type(right.handle, 'pwd > where; exec sleep 600')
  await until(async () => (await work(right.handle)).foregroundProcess === 'sleep')
  assert.equal((await work(right.handle)).childProcessEvidence, 'children', 'a program in the place of the shell')
  assert.equal(execFileSync('/bin/cat', [join(root, 'work/deep/where')], { encoding: 'utf8' }), root + '/work/deep\n')

  const { tab: agent } = await p.call('session.tabs.createTerminal', { ...w, agent: 'claude', launchAgent: 'claude' })
  const { split: shellBeside } = await p.call('terminal.split', { terminal: agent.terminal, direction: 'vertical' })
  await until(async () => (await work(shellBeside.handle)).childProcessEvidence === 'no-children')
  assert.equal((await work(agent.terminal)).childProcessEvidence, 'children')
  assert.equal((await work(agent.terminal)).foregroundProcess, 'claude', 'not the shell it was started through')

  const shape = l => l.tabs.map(x => [x.terminal, x.parentTabId, x.leafId, x.launchAgent, x.parentLayout])
  const before = shape(await p.call('session.tabs.list', w))
  assert.equal(before.length, 5)
  p.close(); p = await page(env, join(root, 'host'))
  assert.deepEqual(shape(await p.call('session.tabs.list', w)), before)
  assert.equal((await work(tab.terminal)).foregroundProcess, 'sleep')

  await p.call('terminal.close', { terminal: right.handle })
  const after = (await p.call('session.tabs.list', w)).tabs.filter(x => x.parentTabId === tab.parentTabId)
  assert.deepEqual(after.map(x => x.terminal), [tab.terminal, below.handle])
  assert.deepEqual(after[0].parentLayout.root, { type: 'split', direction: 'vertical', first: { type: 'leaf', leafId: tab.leafId }, second: { type: 'leaf', leafId: below.leafId } })
  await until(async () => (await work(below.handle)).childProcessEvidence === 'no-children', 'the one that stays')
  for (const x of [tab, agent]) await p.call('session.tabs.close', { ...w, tabId: x.parentTabId })
  assert.deepEqual((await p.call('session.tabs.list', w)).tabs, [])
})
