import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openTabBook } from '../core/pane/tabs.mjs'
import { REFUSED_TERMINAL_METHODS, registerNoTerminals } from '../core/pane/unbuilt.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { mount } from './pane-fixtures/host.mjs'

const w = { worktree: 'repo::/tmp/thing' }
async function setup(t, options = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pane-actions-'))), terminals = backend(), x = { dir, terminals }
  // As the real backend: one that has ended is still known, and is not alive.
  terminals.inspect = async h => ({ alive: terminals.handles.has(h), pid: 7, argv: ['/bin/zsh'], foreground: { pid: 7, argv: ['-zsh'], cwd: dir } })
  x.open = async () => {
    x.b = await openTabBook({ path: join(dir, 'p.db'), terminals, resolveCwd: async () => dir, ...options })
    const h = mount(x.b, terminals)
    x.call = async (...ask) => h.call(...ask)
  }
  x.again = async () => { x.b.close(); await x.open() }
  x.make = async (more = {}) => (await x.call('session.tabs.createTerminal', { ...w, ...more })).tab
  x.see = () => x.b.list(w)
  x.groups = () => x.see().tabGroups.map(g => g.tabOrder)
  await x.open()
  t.after(() => { x.b.close(); rmSync(dir, { recursive: true, force: true }) })
  return x
}

test('a name, a colour and a pin are kept over a restart, and a name can be taken back', async t => {
  const x = await setup(t), { terminal, parentTabId: tabId } = await x.make()
  assert.deepEqual(await x.call('terminal.rename', { terminal, title: '  build\n' }), { rename: { handle: terminal, tabId, title: 'build' } })
  assert.equal((await x.call('session.tabs.setTabProps', { ...w, tabId, color: '#ff0000', isPinned: true })).updated, true)
  await x.again()
  const look = () => { const [{ title, customTitle, color, isPinned }] = x.see().tabs; return { title, customTitle, color, isPinned } }
  assert.deepEqual(look(), { title: 'build', customTitle: 'build', color: '#ff0000', isPinned: true })
  const { snapshotVersion } = x.see()
  await x.call('session.tabs.setTabProps', { ...w, tabId, color: '#ff0000' })
  await x.call('terminal.rename', { terminal, title: 'build' })
  assert.equal(x.see().snapshotVersion, snapshotVersion, 'nothing changed, nothing said')
  await x.call('session.tabs.setTabProps', { ...w, tabId, color: null, isPinned: false, customTitle: null })
  assert.deepEqual(look(), { title: 'thing', customTitle: null, color: undefined, isPinned: undefined })
  await assert.rejects(x.call('session.tabs.setTabProps', { ...w, tabId: 'none', color: null }), { code: 'tab_not_found' })
})

test('a pinned tab goes before the others, and one no longer pinned behind the pinned ones', async t => {
  const x = await setup(t), ids = []
  for (let i = 0; i < 4; i++) ids.push((await x.make()).parentTabId)
  const [a, b, c, d] = ids, pin = (tabId, isPinned) => x.call('session.tabs.setTabProps', { ...w, tabId, isPinned })
  await pin(c, true); await pin(d, true)
  assert.deepEqual(x.groups(), [[c, d, a, b]])
  await pin(c, false); await x.again()
  assert.deepEqual(x.groups(), [[d, c, a, b]])
})

test('a snapshot names the terminals that ended, so that a page can let go of a tab it opened itself', async t => {
  const x = await setup(t), kept = await x.make(), gone = await x.make()
  const list = async () => (await x.call('session.tabs.list', w)).retiredTerminalSurfaces
  assert.equal(await list(), undefined)
  await x.call('terminal.close', { terminal: gone.terminal })
  assert.deepEqual((await list()).map(r => [r.parentTabId, r.leafId, r.terminal]), [[gone.parentTabId, gone.leafId, gone.terminal]])
  // Kept in the book: a page that is still open when the host comes back must not draw it again either.
  await x.again()
  assert.deepEqual((await list()).map(r => r.terminal), [gone.terminal])
  assert.deepEqual(x.see().tabs.map(t => t.terminal), [kept.terminal])
})

test('the chat of a bot keeps its name and its pin, and says why', async t => {
  const x = await setup(t)
  x.b.showChat({ ...w, sessionId: 's', title: 'Ada', agent: 'claude', pinned: true })
  const tabId = 'agent-session:s'
  await assert.rejects(x.call('session.tabs.setTabProps', { ...w, tabId, customTitle: 'Bob' }), { message: /name of its bot/ })
  await assert.rejects(x.call('session.tabs.setTabProps', { ...w, tabId, isPinned: false }), { message: /stays pinned/ })
  await x.call('session.tabs.setTabProps', { ...w, tabId, color: '#00ff00' })
  assert.equal(x.see().tabs[0].color, '#00ff00')
})

test('tabs are put in order, into another group and into a group of their own, and stay there', async t => {
  const x = await setup(t), ids = []
  for (let i = 0; i < 3; i++) ids.push((await x.make()).parentTabId)
  const [a, b, c] = ids, home = x.see().activeGroupId, move = p => x.call('session.tabs.move', { ...w, targetGroupId: home, ...p })
  assert.equal((await move({ kind: 'reorder', tabId: c, tabOrder: [c, a, b] })).moved, true)
  await x.again()
  assert.deepEqual(x.groups(), [[c, a, b]])
  // The page's own name for the group, and a tab it has not heard of yet.
  await move({ kind: 'reorder', targetGroupId: 'page-group', tabId: a, tabOrder: [a, c] })
  assert.deepEqual(x.groups(), [[a, c, b]])
  await assert.rejects(move({ kind: 'reorder', tabId: a, tabOrder: [b, c] }), { code: 'invalid_tab_order' })

  await move({ kind: 'split', tabId: b, splitDirection: 'right' })
  const { tabGroups: [, right], tabGroupLayout, activeGroupId, activeTabId } = x.see()
  assert.deepEqual([x.groups(), activeGroupId, activeTabId.startsWith(b)], [[[a, c], [b]], right.id, true])
  assert.deepEqual(tabGroupLayout, { type: 'split', direction: 'horizontal', first: { type: 'leaf', groupId: home }, second: { type: 'leaf', groupId: right.id } })
  await assert.rejects(move({ kind: 'split', tabId: b, targetGroupId: right.id, splitDirection: 'up' }), { code: 'invalid_tab_move' })
  await move({ kind: 'move-to-group', tabId: a, targetGroupId: right.id, index: 0 })
  await x.again()
  assert.deepEqual(x.groups(), [[c], [a, b]])
  assert.equal(x.see().tabGroups[0].activeTabId, c, 'each group remembers what it shows')
  // A new tab opens where the page says, or beside the one it follows.
  const d = (await x.make({ targetGroupId: right.id, afterTabId: a })).parentTabId, e = (await x.make({ afterTabId: c, select: false })).parentTabId
  assert.deepEqual([x.groups(), x.see().tabGroups[0].activeTabId], [[[c, e], [a, d, b]], c])
  for (const tabId of [c, e]) await x.call('session.tabs.close', { ...w, tabId })
  assert.deepEqual([x.groups(), x.see().tabGroupLayout], [[[a, d, b]], { type: 'leaf', groupId: right.id }], 'an empty group is no group')
  await assert.rejects(move({ kind: 'move-to-group', tabId: a, targetGroupId: 'none' }), { code: 'target_group_not_found' })
  await assert.rejects(move({ kind: 'reorder', tabId: 'none', tabOrder: [] }), { code: 'tab_not_found' })
})

test('a pane becomes a tab of its own with its program; one that cannot is refused', async t => {
  const x = await setup(t), first = await x.make()
  const { split } = await x.call('terminal.split', { terminal: first.terminal, direction: 'vertical' })
  const go = p => x.call('session.tabs.movePaneToNewTab', { ...w, sourceTabId: first.parentTabId, targetTabId: 'new-tab', leafId: split.leafId, ...p })
  assert.deepEqual([(await go({ leafId: 'none' })).reason, (await go({ targetTabId: first.parentTabId })).reason], ['not_held', 'target_tab_exists'])
  assert.equal((await go()).status, 'moved')
  await x.again()
  const [a, b] = x.see().tabs
  assert.deepEqual([a.parentTabId, b.parentTabId, b.terminal, x.terminals.killed], [first.parentTabId, 'new-tab', split.handle, []])
  assert.deepEqual([a.parentLayout.root, b.parentLayout.root], [{ type: 'leaf', leafId: a.leafId }, { type: 'leaf', leafId: split.leafId }])
  assert.equal((await go({ sourceTabId: 'new-tab', targetTabId: 'other' })).reason, 'last_pane')
})

test('a closed tab is opened again where it was, as it looked', async t => {
  const x = await setup(t), a = await x.make(), b = await x.make({ title: 'server' })
  await x.make()
  const sub = join(x.dir, 'sub'); mkdirSync(sub)
  await x.call('session.tabs.setTabProps', { ...w, tabId: b.parentTabId, color: '#123456' })
  x.terminals.inspect = async () => ({ alive: true, foreground: { cwd: sub } })
  await x.call('session.tabs.close', { ...w, tabId: b.parentTabId })
  await x.again()
  const back = await x.call('session.tabs.reopenClosed', w), tab = x.see().tabs.find(t => t.parentTabId === back.tabId)
  assert.deepEqual([back.reopened, tab.title, tab.color, x.groups()[0].indexOf(back.tabId), x.terminals.handles.get([...x.terminals.handles.keys()].at(-1)).cwd],
    [true, 'server', '#123456', 1, sub])
  assert.deepEqual(await x.call('session.tabs.reopenClosed', w), { reopened: false })
  // One that cannot be started again is not lost.
  await x.call('session.tabs.close', { ...w, tabId: a.parentTabId })
  const { create } = x.terminals
  x.terminals.create = async () => { throw Error('no more') }
  await assert.rejects(x.call('session.tabs.reopenClosed', w), /no more/)
  x.terminals.create = create
  assert.equal((await x.call('session.tabs.reopenClosed', w)).reopened, true)
})

test('the pane of a terminal that has ended goes; one that runs stays', async t => {
  const x = await setup(t), a = await x.make(), ask = { ...w, tabId: a.parentTabId, terminal: a.terminal, reason: 'pty-exit', publicationEpoch: 'e' }
  assert.equal((await x.call('session.tabs.closeLifecycle', ask)).refusalReason, 'live-host-pty')
  assert.equal(x.see().tabs.length, 1)
  assert.equal((await x.call('terminal.show', a)).terminal.verdict, 'live')
  x.terminals.handles.clear()
  const { terminal } = await x.call('terminal.show', a)
  assert.deepEqual([terminal.verdict, terminal.connected], ['exited', false])
  assert.equal((await x.call('session.tabs.closeLifecycle', ask)).closed, true)
  assert.equal(x.see().tabs.length, 0)
  await assert.rejects(x.call('session.tabs.closeLifecycle', ask), { code: 'tab_not_found' })
})

test('the list has every terminal of the workspace; one that no tab leads to is shown when asked for and can be ended', async t => {
  const x = await setup(t), a = await x.make({ title: 'one' })
  const stray = await x.terminals.create({ cwd: '/tmp/thing', labels: { worktree: w.worktree, parentTabId: 'p', leafId: 'l' } })
  await x.terminals.create({ cwd: '/', labels: { worktree: 'someone::/else' } }) // not this book's
  const list = await x.call('terminal.list', { worktree: 'id:' + w.worktree, limit: 10 })
  assert.deepEqual(list, { terminals: [{ handle: a.terminal, ptyId: a.ptyId, incarnationId: a.incarnationId, worktreeId: w.worktree, worktreePath: '/tmp/thing',
    branch: '', tabId: a.parentTabId, leafId: a.leafId, title: 'one', connected: true, writable: true, lastOutputAt: null, preview: '', executionHostId: 'local', verdict: 'live' }],
  totalCount: 1, truncated: false, hostScope: { hostIds: ['local'], omittedHostIds: [] } })
  const all = await x.call('terminal.list', { strays: true })
  assert.deepEqual(all.terminals.map(t => [t.orphaned ?? false, t.cwd]), [[false, x.dir], [true, '/tmp/thing']])
  await x.call('terminal.close', { terminal: all.terminals[1].handle })
  assert.deepEqual(x.terminals.killed, [stray.handle])
  await assert.rejects(x.call('terminal.close', { terminal: all.terminals[1].handle }), { code: 'terminal_handle_stale' })
})

test('stopping a workspace ends all of it; stopping by name ends nothing when the names no longer fit', async t => {
  const x = await setup(t), a = await x.make(), b = await x.make()
  const exact = p => x.call('terminal.stopExact', { ...w, ...p })
  await assert.rejects(exact({ expectedPtyIds: [a.ptyId], keepHistory: true }), { code: 'not_built' })
  await assert.rejects(exact({ expectedPtyIds: [a.ptyId, 'gone'] }), { code: 'exact_terminal_stop_mismatch' })
  assert.deepEqual(x.terminals.killed, [])
  assert.deepEqual(await exact({ expectedPtyIds: [a.ptyId] }), { stopped: 1, stoppedPtyIds: [a.ptyId], livePtyIds: [a.ptyId], postStopVerified: true })
  assert.deepEqual(x.see().tabs.map(t => t.terminal), [b.terminal])
  await x.terminals.create({ cwd: '/', labels: { worktree: w.worktree } })
  assert.deepEqual(await x.call('terminal.stop', w), { stopped: 2 })
  assert.equal(x.terminals.handles.size, 0)
})

test('a workspace that is being removed: what was starting is ended too, nothing new starts, and a failure is said', async t => {
  const x = await setup(t)
  let go
  const { create, kill } = x.terminals
  x.terminals.create = async p => { await new Promise(r => { go = r }); return create.call(x.terminals, p) }
  const late = x.make(); while (!go) await new Promise(setImmediate)
  const held = x.b.vacate(w.worktree); go(); await late
  const { release } = await held
  assert.equal(x.terminals.handles.size, 0)
  await assert.rejects(x.make(), { code: 'workspace_leaving' })
  release(); x.terminals.create = create
  await x.make()
  x.terminals.kill = async () => { throw Error('it does not listen') }
  await assert.rejects(x.b.vacate({ repoId: 'repo' }), { code: 'terminals_not_stopped', message: /it does not listen/ })
  assert.equal(x.see().tabs.length, 1)
  x.terminals.kill = kill
  await x.make(); await x.call('session.tabs.createTerminal', { worktree: 'repository::/other' });
  (await x.b.vacate({ repoId: 'repo' })).release()
  assert.deepEqual([x.see().tabs.length, x.terminals.handles.size], [0, 1])
})

test('before a workspace is removed: the names of what runs in all its terminals, also one that no tab has', async t => {
  let list = [{ pid: 7, ppid: 1, pgid: 7, name: '-zsh' }, { pid: 9, ppid: 7, pgid: 9, name: 'npm run dev --token=abc' }, { pid: 11, ppid: 1, pgid: 11, name: 'vim' }]
  const x = await setup(t, { processes: async () => list }), front = new Map()
  const { inspect } = x.terminals
  x.terminals.inspect = async h => ({ ...await inspect(h), ...(front.has(h) ? { foreground: front.get(h) } : {}) })
  await x.make(); await x.make()
  const [first] = x.terminals.handles.keys()
  assert.deepEqual(await x.b.programs(w), { names: [], complete: true })
  front.set(first, { pid: 9, argv: ['npm'] })
  const stray = await x.terminals.create({ cwd: '/', labels: { worktree: w.worktree } })
  front.set(stray.handle, { pid: 11, argv: ['vim'] })
  assert.deepEqual(await x.b.programs(w), { names: ['npm', 'vim'], complete: true })
  front.set(stray.handle, null)
  assert.deepEqual(await x.b.programs(w), { names: ['npm'], complete: false })
  assert.deepEqual(await x.b.programs({ worktree: 'repo::/tmp/other' }), { names: [], complete: true })
  list = null
  assert.deepEqual(await x.b.programs(w), { names: [], complete: false })
})

test('clearing reaches what the backend keeps: all of it at a prompt, only the past under a program', async t => {
  const x = await setup(t), { terminal } = await x.make(), printed = []
  await assert.rejects(x.call('terminal.clearBuffer', { terminal }), { code: 'not_built' })
  x.terminals.print = async (h, b) => { printed.push(b) }
  await x.call('terminal.clearBuffer', { terminal })
  assert.deepEqual([printed.pop(), x.terminals.attached.at(-1).writes.join()], ['\x1b[H\x1b[2J\x1b[3J', '\x0c'])
  x.terminals.inspect = async () => ({ alive: true, pid: 7, argv: ['/bin/zsh'], foreground: { pid: 9, argv: ['vim'] } })
  const { length } = x.terminals.attached
  await x.call('terminal.clearBuffer', { terminal })
  assert.deepEqual([printed.pop(), x.terminals.attached.length], ['\x1b[3J', length])
  await x.call('terminal.resetInputModes', { terminal })
  assert.match(printed.pop(), /\?1000l.*\?1004l/s)
})

test('agent state: only the pane the agent runs in is one', async t => {
  let state = 'waiting'
  const x = await setup(t, { agents: { launch: (_o, create) => create(), start() {}, left: async () => {}, status: () => state && { state } } })
  const agent = await x.make({ agent: 'claude' }), shell = await x.make()
  const ask = async m => [await x.call(m, agent), await x.call(m, shell)]
  assert.deepEqual(await ask('terminal.isRunningAgent'), [{ isRunningAgent: true }, { isRunningAgent: false }])
  const said = async () => (await ask('terminal.agentStatus')).map(r => [r.agentStatus.isRunningAgent, r.agentStatus.status])
  assert.deepEqual(await said(), [[true, 'permission'], [false, null]])
  state = null
  assert.deepEqual(await said(), [[true, null], [false, null]])
})

// Every terminal.* and session.* the page's own sources name. Without this a method nobody built is
// answered with nothing, and the page takes that for done.
test('whatever the page can call is either done or refused in words', async t => {
  const x = await setup(t), { methods, streams } = mount(x.b, x.terminals), root = fileURLToPath(new URL('../desktop/src/', import.meta.url))
  const catalog = readFileSync(join(root, 'shared/rpc-contract/rpc-params-catalog.generated.ts'), 'utf8')
  const all = [...catalog.matchAll(/^ {2}'((?:terminal|session)\.[A-Za-z.]+)'/gm)].map(m => m[1])
  assert.ok(all.length > 40)
  const named = new Set()
  for (const at of ['renderer/src', 'preload', 'shared']) for (const f of readdirSync(join(root, at), { recursive: true })) {
    if (!/\.tsx?$/.test(f) || /\.(spec|fixture|generated)\./.test(f)) continue
    const text = readFileSync(join(root, at, f), 'utf8')
    for (const m of all) if (text.includes(`'${m}'`)) named.add(m)
  }
  // Streams' own ends, and what the host answers with nothing because there is nothing (core/rpc/absent.mjs).
  const elsewhere = ['session.tabs.unsubscribe', 'session.tabs.unsubscribeAll', 'terminal.subscribeClaudeAgentViews', 'terminal.unsubscribe']
  const missing = set => [...named].filter(m => !set.has(m) && !streams.has(m) && !elsewhere.includes(m))
  assert.deepEqual(missing(methods), [])
  for (const m of REFUSED_TERMINAL_METHODS) await assert.rejects(async () => methods.get(m)({}, {}), e => ['not_built', 'method_not_found'].includes(e.code) && !!e.message, m)
  const none = new Map(); registerNoTerminals((k, v) => none.set(k, v), 'It did not start.')
  assert.throws(() => none.get('terminal.rename')({}), { code: 'no_terminal_backend', message: 'It did not start.' })
})
