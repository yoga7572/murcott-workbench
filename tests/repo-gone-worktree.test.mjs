import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { assemble } from '../core/rpc/assemble.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { openTabBook } from '../core/pane/tabs.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'
import { world } from './agent-fixtures/world.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { until } from './patience.mjs'

const method = 'worktree.teardownMissingTerminals'
const where = worktree => ({ worktree })
function add(place, root, name) {
  const dir = path.join(place.dir, name)
  place.git(root, 'worktree', 'add', '-qb', name, dir)
  return dir
}
async function shop(t, options = {}) {
  const place = scratch(t), root = place.repository('shop'), calls = []
  const page = projects(t, place, { vacate: async id => {
    calls.push(['vacate', id])
    return { forget: () => calls.push(['forget', id]), release: () => calls.push(['release', id]) }
  }, ...options })
  const { repo } = await page.ask('repo.add', { path: root })
  const id = dir => repo.id + '::' + dir
  return { place, root, page, repo, id, calls, ask: (worktreeIds, more) => page.ask(method, { repo: repo.id, worktreeIds, ...more }) }
}

test('the whole host removes only the vanished workspace, including closed tabs and across a restart', async t => {
  const place = scratch(t), root = place.repository('shop'), other = place.repository('other'),
    lost = add(place, root, 'lost'), kept = add(place, root, 'kept'), stateDir = path.join(place.dir, 'state')
  mkdirSync(stateDir)
  let close, parts, ask
  async function open() {
    const host = createRpcHost(), got = new Map()
    parts = await assemble(host, { stateDir, env: { ...place.env, MURCOTT_TERMINALS: 'echo' } })
    const line = host.connection({ sendText: text => { const m = JSON.parse(text); got.set(m.id, m) }, sendBinary() {} })
    let last = 0
    ask = async (method, params) => {
      const id = String(++last)
      await line.onText(JSON.stringify({ id, method, params }))
      assert.ok(got.get(id)?.ok, JSON.stringify(got.get(id)?.error))
      return got.get(id).result
    }
    close = async () => { line.onClose(); await parts.close() }
  }
  await open()
  t.after(async () => { await close?.() })
  const { repo } = await ask('repo.add', { path: root }), second = (await ask('repo.add', { path: other })).repo
  const gone = repo.id + '::' + lost, alive = [repo.id + '::' + kept, second.id + '::' + other, repo.id + '::' + root]
  const tabs = async id => (await ask('session.tabs.list', where(id))).tabs
  const make = async id => (await ask('session.tabs.createTerminal', where(id))).tab
  const before = []
  for (const id of alive) before.push((await make(id)).id)
  const ended = await make(gone)
  const closed = await make(gone)
  await ask('session.tabs.close', { ...where(gone), tabId: closed.id })
  const endedHandle = (await parts.terminals.list()).find(r => r.labels?.worktree === gone)?.handle
  assert.ok(endedHandle)
  assert.equal((await tabs(gone))[0].id, ended.id)
  place.git(root, 'worktree', 'remove', lost)
  assert.deepEqual(await ask(method, { repo: repo.id, worktreeIds: [gone, ...alive], connectionId: null }), { stoppedWorktreeIds: [gone] })
  assert.deepEqual(await tabs(gone), [])
  assert.ok(!(await parts.terminals.list()).some(r => r.handle === endedHandle && r.alive !== false))
  assert.deepEqual(await ask('session.tabs.reopenClosed', where(gone)), { reopened: false })
  for (const [i, id] of alive.entries()) assert.deepEqual((await tabs(id)).map(r => r.id), [before[i]])
  await close(); close = null; await open()
  assert.deepEqual(await tabs(gone), [])
  assert.deepEqual(await ask('session.tabs.reopenClosed', where(gone)), { reopened: false })
  for (const [i, id] of alive.entries()) assert.deepEqual((await tabs(id)).map(r => r.id), [before[i]])
  assert.ok(!(await parts.terminals.list()).some(r => r.labels?.worktree === gone && r.alive !== false))
})

test('a directory deleted but still listed by git stays until prune; a moved worktree only ends its old id', async t => {
  const x = await shop(t), { place, root, id } = x
  const dir = add(place, root, 'pruned')
  await x.page.ask('worktree.set', { worktree: id(dir), comment: 'keep this note' })
  x.page.announced.length = 0
  rmSync(dir, { recursive: true })
  const listing = await x.page.ask('worktree.detectedList', { repo: x.repo.id })
  assert.equal(listing.worktrees.find(row => row.id === id(dir)).prunable, true)
  assert.deepEqual(await x.ask([id(dir)]), { stoppedWorktreeIds: [] })
  assert.deepEqual(x.calls, [])
  place.git(root, 'worktree', 'prune')
  assert.deepEqual(await x.ask([id(dir)]), { stoppedWorktreeIds: [id(dir)] })
  place.git(root, 'worktree', 'add', '-q', dir, 'pruned')
  assert.equal((await x.page.ask('worktree.show', { worktree: id(dir) })).worktree.comment, 'keep this note')
  const old = add(place, root, 'moved'), moved = path.join(place.dir, 'new')
  place.git(root, 'worktree', 'move', old, moved)
  assert.deepEqual(await x.ask([id(old), id(moved)]), { stoppedWorktreeIds: [id(old)] })
  assert.deepEqual(x.calls, [dir, old].flatMap(d => ['vacate', 'forget', 'release'].map(k => [k, id(d)])))
  assert.deepEqual(x.page.announced.filter(e => e.type === 'worktreesChanged'), [])
})

test('uncertain paths stay: file parent, symlink loop, missing parent, existing directory and broken symlink', async t => {
  const x = await shop(t), { place, id } = x, p = name => path.join(place.dir, name)
  writeFileSync(p('file'), '')
  symlinkSync(p('loop'), p('loop'))
  mkdirSync(p('present'))
  symlinkSync(p('not-there'), p('broken'))
  const uncertain = [p('file/child'), p('loop/child'), p('absent/child'), p('present'), p('broken')]
  const gone = id(p('gone'))
  await assert.rejects(x.ask([...uncertain.map(id), gone]), error => {
    assert.equal(error.code, 'terminals_kept')
    for (const dir of uncertain) assert.ok(error.message.includes(dir), dir)
    assert.match(error.message, /ENOTDIR/); assert.match(error.message, /ELOOP/); assert.match(error.message, /ENOENT/)
    return true
  })
  assert.deepEqual(x.calls, ['vacate', 'forget', 'release'].map(k => [k, gone]))
})

test('an unreadable parent is not a missing checkout', { skip: process.getuid?.() === 0 }, async t => {
  const x = await shop(t), parent = path.join(x.place.dir, 'blocked'), dir = path.join(parent, 'child')
  mkdirSync(parent); chmodSync(parent, 0)
  try {
    await assert.rejects(x.ask([x.id(dir)]), error => error.code === 'terminals_kept' && error.message.includes(dir) && /EACCES/.test(error.message))
    assert.deepEqual(x.calls, [])
  } finally { chmodSync(parent, 0o700) }
})

test('a project moved away or replaced by an empty directory in another repository cannot authorize cleanup', async t => {
  const place = scratch(t), parent = place.repository('parent'), root = place.repository('parent/shop')
  const calls = [], page = projects(t, place, { vacate: async id => { calls.push(id); throw Error('must not stop') } })
  const { repo } = await page.ask('repo.add', { path: root }), params = { repo: repo.id, worktreeIds: [repo.id + '::' + path.join(parent, 'gone')] }
  renameSync(root, path.join(place.dir, 'away'))
  await assert.rejects(page.ask(method, params), { code: 'not_a_git_repository' })
  mkdirSync(root)
  await assert.rejects(page.ask(method, params), { code: 'not_a_git_repository' })
  assert.deepEqual(calls, [])
})

test('a busy CLI loses its seat and queued message, but a dispatch in the main workspace survives', async t => {
  const w = await world(t), x = await shop(t, { vacate: id => w.tabs.vacate(id) })
  const gone = add(x.place, x.root, 'gone'), worktree = x.id(gone), main = x.id(x.root)
  const { tab } = await w.tabs.createTerminal({ worktree, agent: 'claude', launchAgent: 'claude' })
  w.hook(tab.parentTabId, 'SessionStart'); await w.round()
  w.idle = false; w.hook(tab.parentTabId, 'UserPromptSubmit', { prompt_id: 'p', prompt: 'busy' }); await w.round(); await w.round()
  assert.equal(w.tabs.list(where(worktree)).tabs[0].agentStatus.state, 'working')
  w.agents.seats.enqueue(tab.parentTabId, 'never sent')
  assert.deepEqual(w.agents.seats.outbox(tab.parentTabId).map(r => r.status), ['queued'])
  const stray = 'stray@998'
  w.live.set(stray, { worktree })
  const handle = 'dispatch@999'
  w.live.set(handle, { murcott_dispatch: 'dispatch' })
  const dispatch = await w.tabs.openDispatch({ worktree: main, handle, cwd: gone, title: 'Dispatch' })
  x.place.git(x.root, 'worktree', 'remove', gone)
  assert.deepEqual(await x.ask([worktree]), { stoppedWorktreeIds: [worktree] })
  await until(() => !w.agents.seats.seats().length)
  assert.deepEqual(w.agents.seats.outbox(tab.parentTabId).map(r => r.status), ['cancelled'])
  assert.deepEqual(w.tabs.list(where(worktree)).tabs, [])
  assert.ok(!w.live.has('t1@1001'))
  assert.ok(!w.live.has(stray))
  assert.ok(w.live.has(handle))
  assert.equal(w.tabs.list(where(main)).tabs[0].parentTabId, dispatch.tabId)
})

test('one failed stop leaves its tab intact and does not prevent the next workspace from stopping', async t => {
  const terminals = backend(), tabs = await openTabBook({ path: ':memory:', terminals })
  t.after(() => tabs.close())
  const x = await shop(t, { vacate: id => tabs.vacate(id) })
  const first = x.id(path.join(x.place.dir, 'first')), second = x.id(path.join(x.place.dir, 'second'))
  const a = (await tabs.createTerminal(where(first))).tab, b = (await tabs.createTerminal(where(second))).tab
  const handle = tabs.lookup(a.terminal).handle, kill = terminals.kill
  terminals.kill = h => { if (h === handle) throw Error('still running'); return kill(h) }
  await assert.rejects(x.ask([first, second]), error => error.code === 'terminals_kept' && error.message.includes(first.split('::')[1]) && /still running/.test(error.message))
  assert.deepEqual(tabs.list(where(first)).tabs.map(t => t.id), [a.id])
  assert.deepEqual(tabs.list(where(second)).tabs, [])
  assert.ok(terminals.handles.has(handle))
  assert.equal(terminals.handles.size, 1)
  assert.notEqual(b.id, a.id)
})

test('validates parameters, scopes to the local project, deduplicates and answers both request forms', async t => {
  const x = await shop(t), dir = path.join(x.place.dir, 'gone'), gone = x.id(dir)
  for (const invalid of [undefined, null, {}, 'x', [null], [''], [42], Array(10001).fill(gone)])
    await assert.rejects(x.ask(invalid), { code: 'invalid_argument' })
  for (const connectionId of ['', false, 'remote']) await assert.rejects(x.ask([gone], { connectionId }), { code: 'repo_not_found' })
  const foreign = (await x.page.ask('repo.add', { path: x.place.repository('other') })).repo
  const ids = [foreign.id + '::' + dir, 'folder:other', x.id('relative'), x.id(x.root), gone, gone]
  assert.deepEqual(await x.ask(ids), { stoppedWorktreeIds: [gone] })
  assert.deepEqual(x.calls, ['vacate', 'forget', 'release'].map(k => [k, gone]))
  x.calls.length = 0
  const [answer] = await x.page.stream(method, { repo: x.repo.id, worktreeIds: [gone] })
  assert.equal(answer.ok, true)
  assert.deepEqual(answer.result, { stoppedWorktreeIds: [gone] })
  assert.deepEqual(x.calls, ['vacate', 'forget', 'release'].map(k => [k, gone]))
  x.calls.length = 0
  const folder = path.join(x.place.dir, 'folder'); mkdirSync(folder)
  const plain = (await x.page.ask('repo.add', { path: folder, kind: 'folder' })).repo
  assert.deepEqual(await x.page.ask(method, { repo: plain.id, worktreeIds: [plain.id + '::' + dir] }), { stoppedWorktreeIds: [] })
  assert.deepEqual(x.calls, [])
})

test('a failure obtaining a fresh git worktree list never reaches vacate', async t => {
  const place = scratch(t), root = place.repository('shop'), calls = []
  const git = async (cwd, args, options) => args[0] === 'worktree' && args[1] === 'list'
    ? { code: 1, stdout: '', stderr: 'cannot list worktrees' }
    : place.runner(cwd, args, options)
  git.close = place.runner.close
  const page = projects(t, place, { git, vacate: async id => { calls.push(id); throw Error('must not stop') } })
  const { repo } = await page.ask('repo.add', { path: root })
  await assert.rejects(page.ask(method, { repo: repo.id, worktreeIds: [repo.id + '::' + path.join(place.dir, 'gone')] }),
    error => error.code === 'git_failed' && /cannot list worktrees/.test(error.message))
  assert.deepEqual(calls, [])
})
