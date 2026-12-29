// The task line of the new host on made-up projects: a terminal in memory, seats that act through the
// real seat command, and requests through the real connection code of the host.
import './own-home.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { openTasks } from '../core/tasks/engine.mjs'
import { registerTasksRpc } from '../core/tasks/rpc.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { fakeTerminal, gitIn, seat, until } from './app-fixture.mjs'

export { fakeTerminal, gitIn, seat, until }
export function place(t) {
  const root = realpathSync(mkdtempSync('/tmp/mt-'))
  t.after(() => { execFileSync('chmod', ['-R', 'u+w', root]); rmSync(root, { recursive: true, force: true }) })
  return root
}
/** A project as core/repo names it, with a repository of one commit. */
export function made(root, id, { git: isGit = true } = {}) {
  const path = join(root, 'repos', id), home = join(root, 'home')
  for (const dir of [path, home]) mkdirSync(dir, { recursive: true })
  const git = gitIn(path, home)
  writeFileSync(join(path, 'sum.mjs'), 'export const sum = 1\n')
  if (isGit) { git('init', '-q', '-b', 'main'); git('add', '.'); git('commit', '-qm', 'base') }
  return { id, path, displayName: id.toUpperCase(), kind: 'git', workspaces: join(root, 'workspaces'), git, home }
}
/** Asks a host as the page does; a refusal is thrown with its code and data. */
export function asking(host) {
  let n = 0
  const waiting = new Map()
  const page = host.connection({ sendText(text) { const r = JSON.parse(text); waiting.get(r.id)?.(r) }, sendBinary() {}, close() {} })
  const raw = (method, params) => new Promise(yes => { const id = 'q' + ++n; waiting.set(id, yes); page.onText(JSON.stringify({ id, method, params })) })
  return { raw, async ask(method, params) {
    const r = await raw(method, params)
    if (!r.ok) throw Object.assign(Error(r.error.message), r.error)
    assert.equal(r._meta.source, 'real', method)
    return r.result
  } }
}
export async function boot(t, { root = place(t), projects = [made(root, 'one')], programs, backend = fakeTerminal(), checks = ['true'], tabs, ...more } = {}) {
  const events = [], logs = [], all = new Map(projects.map(p => [p.id, p]))
  const found = programs ?? (async () => ({ path: process.env.PATH, programs: { claude: process.execPath } }))
  const x = { root, all, backend, events, logs,
    async start() {
      x.tasks = await openTasks({ dir: join(root, 'state'), project: id => all.get(id) ?? null, programs: found, backend, hasPreview: tabs?.hasPreview,
        socket: backend && '/nonexistent/core.sock', emit: e => events.push(e), log: text => logs.push(text),
        homes: { claude: join(root, 'native'), codex: join(root, 'native') }, ...more })
      const host = createRpcHost()
      registerTasksRpc(host, x.tasks, { tabs })
      Object.assign(x, asking(host))
    },
    async restart() { await x.tasks.close(); await x.start() } }
  await x.start()
  t.after(() => x.tasks.close())
  if (checks) for (const p of projects) if (p.git && p.kind === 'git') await x.ask('tasks.settings', { project: p.id, checks }).catch(() => {})
  x.cards = async (task = 'T1', project = projects[0].id) => (await x.ask('tasks.get', { project, task })).cards
  return x
}
/** The newest terminal has a CLI that is ready, and the host has handed the packet over. */
export async function handed(x, n = 1) {
  await until(() => x.backend.terminals.length >= n, 'a terminal was opened')
  const term = x.backend.terminals[n - 1]
  term.status = 'idle'
  await until(() => term.typed.length > 0, 'the packet was handed over')
  return term
}
export async function deliver(x, term, text, home = join(x.root, 'home')) {
  const git = gitIn(term.cwd, home)
  writeFileSync(join(term.cwd, 'sum.mjs'), text)
  git('add', '-A'); git('commit', '-qm', 'work')
  const cand = await seat(term, ['candidate', 'a note']), receipt = await seat(term, ['receipt', '--done'], 'ran it: ok\n')
  assert.deepEqual([cand.code, receipt.code], [0, 0], cand.err + receipt.err)
  term.status = 'idle'
  return git('rev-parse', 'HEAD')
}
