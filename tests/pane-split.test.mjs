import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openTabBook } from '../core/pane/tabs.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { mount } from './pane-fixtures/host.mjs'
import { world } from './agent-fixtures/world.mjs'

const w = { worktree: 'id:demo::/example' }
const leaf = leafId => ({ type: 'leaf', leafId })
const beside = (direction, first, second) => ({ type: 'split', direction, first, second })
async function setup(t, terminals = backend(), path = ':memory:') {
  const tabs = await openTabBook({ path, terminals, resolveCwd: () => '/fixture' })
  t.after(() => { try { tabs.close() } catch {} })
  const host = mount(tabs, terminals)
  return { tabs, terminals, host, split: (terminal, direction) => host.call('terminal.split', { terminal, direction, telemetrySource: 'keyboard' }) }
}
const row = (tabs, leafId) => tabs.list(w).tabs.find(x => x.leafId === leafId)

test('vertical puts a second terminal to the right, horizontal one below; it is the same tab', async t => {
  for (const [asked, drawn] of [['vertical', 'vertical'], ['horizontal', 'horizontal'], [undefined, 'horizontal']]) {
    const { tabs, terminals, host, split } = await setup(t), seen = []
    const { tab } = await host.call('session.tabs.createTerminal', w)
    tabs.subscribe(w, e => seen.push(e))
    const { split: made, frameSeq } = await split(tab.terminal, asked), now = tabs.list(w)
    assert.deepEqual(Object.keys(made).sort(), ['handle', 'leafId', 'paneRuntimeId', 'tabId'])
    assert.equal(made.tabId, tab.parentTabId); assert.notEqual(made.leafId, tab.leafId); assert.equal(frameSeq, now.snapshotVersion)
    assert.deepEqual(now.tabs.map(x => [x.parentTabId, x.leafId, x.isActive]), [[made.tabId, tab.leafId, false], [made.tabId, made.leafId, true]])
    for (const x of now.tabs) {
      assert.deepEqual(x.parentLayout.root, beside(drawn, leaf(tab.leafId), leaf(made.leafId)))
      assert.equal(x.parentLayout.activeLeafId, made.leafId)
      assert.deepEqual(x.parentLayout.ptyIdsByLeafId, Object.fromEntries(now.tabs.map(y => [y.leafId, y.ptyId])))
    }
    assert.equal(now.activeTabId, made.tabId + '::' + made.leafId)
    assert.deepEqual(now.tabGroups[0].tabOrder, [made.tabId])
    assert.equal(seen.length, 2); assert.equal(seen.at(-1).tabs.length, 2)
    assert.deepEqual([...terminals.handles.values()].at(-1).labels, { worktree: 'demo::/example', parentTabId: made.tabId, leafId: made.leafId })
    assert.equal(tabs.resolvePane({ worktreeId: w.worktree, paneKey: made.tabId + ':' + made.leafId }).terminal.handle, made.handle)
  }
})

test('two by two: closing panes leaves the others; closing the tab ends the rest', async t => {
  const { tabs, terminals, host, split } = await setup(t)
  const { tab: a } = await host.call('session.tabs.createTerminal', w)
  const { tab: next } = await host.call('session.tabs.createTerminal', { ...w, title: 'next' })
  const { split: b } = await split(a.terminal, 'vertical')
  const { split: c } = await split(a.terminal, 'horizontal'), { split: d } = await split(b.handle, 'horizontal')
  const root = () => tabs.list(w).tabs.find(x => x.parentTabId === a.parentTabId).parentLayout.root
  assert.deepEqual(root(), beside('vertical', beside('horizontal', leaf(a.leafId), leaf(c.leafId)), beside('horizontal', leaf(b.leafId), leaf(d.leafId))))
  assert.deepEqual(tabs.list(w).tabGroups[0].tabOrder, [a.parentTabId, next.parentTabId])
  // A tab opened after this one goes behind all of its panes.
  const { tab: after } = await host.call('session.tabs.createTerminal', { ...w, title: 'after', afterTabId: a.parentTabId })
  assert.deepEqual(tabs.list(w).tabGroups[0].tabOrder, [a.parentTabId, after.parentTabId, next.parentTabId])

  host.call('session.tabs.updatePaneLayout', { ...w, tabId: a.parentTabId, root: root(), expandedLeafId: a.leafId, titlesByLeafId: { [a.leafId]: 'one', [d.leafId]: 'four' }, renamedLeafIds: [a.leafId] })
  host.call('session.tabs.activate', { ...w, tabId: a.parentTabId, leafId: a.leafId })
  assert.equal(tabs.list(w).activeTabId, a.id)
  await host.call('terminal.close', { terminal: a.terminal })
  assert.deepEqual(root(), beside('vertical', leaf(c.leafId), beside('horizontal', leaf(b.leafId), leaf(d.leafId))))
  const { parentLayout } = row(tabs, c.leafId)
  assert.deepEqual([parentLayout.activeLeafId, parentLayout.expandedLeafId, parentLayout.titlesByLeafId, parentLayout.renamedLeafIds], [c.leafId, null, { [d.leafId]: 'four' }, []])
  assert.equal(tabs.list(w).activeTabId, a.parentTabId + '::' + c.leafId)
  // A row's own id names one pane.
  await host.call('session.tabs.close', { ...w, tabId: a.parentTabId + '::' + b.leafId })
  assert.deepEqual(root(), beside('vertical', leaf(c.leafId), leaf(d.leafId))); assert.equal(terminals.killed.length, 2)
  await host.call('session.tabs.close', { ...w, tabId: a.parentTabId })
  assert.equal(terminals.killed.length, 4)
  assert.deepEqual(tabs.list(w).tabs.map(x => x.title), ['after', 'next'])
})

test('after a restart the layout and both terminals are back; one that ended meanwhile is taken out', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pane-split-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'book.sqlite'), terminals = backend()
  let x = await setup(t, terminals, path)
  const { tab } = await x.host.call('session.tabs.createTerminal', w)
  const { split: b } = await x.split(tab.terminal, 'vertical'), { split: c } = await x.split(b.handle, 'horizontal')
  const before = x.tabs.list(w)
  assert.equal(before.tabs.length, 3)
  x.tabs.close(); x = await setup(t, terminals, path)
  assert.deepEqual(x.tabs.list(w), before)
  assert.deepEqual(await x.host.call('session.tabs.listAll'), { snapshots: [before] })
  const { handle } = x.tabs.lookup(b.handle)
  x.tabs.close(); terminals.handles.delete(handle); x = await setup(t, terminals, path)
  assert.deepEqual(x.tabs.list(w).tabs.map(y => y.terminal), [tab.terminal, c.handle])
  assert.deepEqual(row(x.tabs, tab.leafId).parentLayout.root, beside('vertical', leaf(tab.leafId), leaf(c.leafId)))
})

test('two splits at once both stay, and a layout drawn before a split does not lose it', async t => {
  const { tabs, host, split } = await setup(t)
  const { tab } = await host.call('session.tabs.createTerminal', w), old = tab.parentLayout.root
  const [{ split: b }, { split: c }] = await Promise.all([split(tab.terminal, 'vertical'), split(tab.terminal, 'vertical')])
  host.call('session.tabs.updatePaneLayout', { ...w, tabId: tab.parentTabId, root: old })
  const root = row(tabs, tab.leafId).parentLayout.root
  assert.deepEqual(root, beside('vertical', beside('vertical', leaf(tab.leafId), leaf(c.leafId)), leaf(b.leafId)))
  // The sizes a person drags are kept.
  host.call('session.tabs.updatePaneLayout', { ...w, tabId: tab.parentTabId, root: { ...root, ratio: 0.3 } })
  assert.equal(row(tabs, c.leafId).parentLayout.root.ratio, 0.3)
})

test('a split starts where the person is; what it cannot do is refused and leaves no terminal behind', async t => {
  const here = await realpath(await mkdtemp(join(tmpdir(), 'pane-here-')))
  t.after(() => rm(here, { recursive: true, force: true }))
  const { tabs, terminals, host, split } = await setup(t), { tab } = await host.call('session.tabs.createTerminal', w)
  const cwds = () => [...terminals.handles.values()].map(x => x.cwd)
  await split(tab.terminal)
  terminals.inspect = async () => ({ alive: true, foreground: { cwd: here } }); await split(tab.terminal)
  terminals.inspect = async () => ({ alive: true, foreground: { cwd: here + '/gone' } }); await split(tab.terminal)
  terminals.inspect = async () => { throw Error('no answer') }; await split(tab.terminal)
  assert.deepEqual(cwds(), ['/fixture', '/fixture', here, '/fixture', '/fixture'])
  for (const extra of [{ command: 'ls' }, { env: { A: '1' } }, { cwd: '/' }]) {
    await assert.rejects(host.call('terminal.split', { terminal: tab.terminal, ...extra }), { code: 'unsupported_terminal_launch' })
  }
  await assert.rejects(split('term_none'), { code: 'terminal_handle_stale' })
  await assert.rejects(host.call('terminal.split', { terminal: tab.terminal, expectedIncarnationId: 'old' }), { code: 'terminal_handle_stale' })
  // The source closes while the new shell starts.
  const create = terminals.create, many = terminals.handles.size
  let go
  terminals.create = spec => new Promise(yes => { go = () => yes(create(spec)) })
  const late = split(tab.terminal, 'vertical')
  while (!go) await new Promise(setImmediate)
  await host.call('terminal.close', { terminal: tab.terminal }); go()
  await assert.rejects(late, { code: 'terminal_handle_stale' })
  assert.equal(terminals.handles.size, many - 1); assert.equal(tabs.list(w).tabs.length, many - 1)
})

test('closing a tab when one program will not end keeps only that pane', async t => {
  const { tabs, terminals, host, split } = await setup(t), { tab } = await host.call('session.tabs.createTerminal', w)
  const { split: b } = await split(tab.terminal, 'vertical'), stuck = tabs.lookup(b.handle).handle, kill = terminals.kill
  terminals.kill = async h => { if (h === stuck) throw Error('still there'); return kill(h) }
  await assert.rejects(host.call('session.tabs.close', { ...w, tabId: tab.parentTabId }), /still there/)
  assert.deepEqual(tabs.list(w).tabs.map(x => [x.terminal, x.parentLayout.root]), [[b.handle, leaf(b.leafId)]])
})

// Seen in the real window: the page saved its layout while the shell was still ending, the answer
// named the pane once more, and the page drew it again with nothing behind it.
test('a pane that is being closed is in no answer; if it will not end it comes back', async t => {
  const { tabs, terminals, host, split } = await setup(t), { tab } = await host.call('session.tabs.createTerminal', w)
  const { split: b } = await split(tab.terminal, 'vertical'), seen = [], kill = terminals.kill
  tabs.subscribe(w, e => seen.push(e)); seen.length = 0
  let end, refuse
  terminals.kill = h => new Promise((yes, no) => { end = () => yes(kill(h)); refuse = () => no(Error('still there')) })
  const save = () => host.call('session.tabs.updatePaneLayout', { ...w, tabId: tab.parentTabId, root: leaf(tab.leafId), expandedLeafId: null, chatLeafId: null })
  let asked = host.call('terminal.close', { terminal: b.handle }); save(); refuse()
  await assert.rejects(asked, /still there/)
  assert.deepEqual(seen.map(e => e.tabs.map(x => x.leafId)), [[tab.leafId], [tab.leafId, b.leafId]])
  assert.deepEqual(seen.map(e => e.tabs[0].parentLayout.root), [leaf(tab.leafId), beside('vertical', leaf(tab.leafId), leaf(b.leafId))])
  seen.length = 0
  asked = host.call('terminal.close', { terminal: b.handle }); save(); end(); await asked
  assert.equal(seen.length, 2)
  for (const e of [...seen, tabs.list(w)]) {
    assert.deepEqual(e.tabs.map(x => [x.leafId, x.isActive, x.parentLayout.root]), [[tab.leafId, true, leaf(tab.leafId)]])
    assert.deepEqual(Object.keys(e.tabs[0].parentLayout.ptyIdsByLeafId), [tab.leafId])
  }
})

// Seen in the real window: Cmd+T did nothing, because the page named the root group it had made itself
// (name-based UUID of the workspace key) and the host refused it.
test("a new tab that names the page's own group goes into the host's group, and the answer says so", async t => {
  const { tabs, host } = await setup(t), own = '35487bfa-f134-51df-a4ab-54c8517f7085', order = () => tabs.list(w).tabGroups
  // Before the host has a group at all, and after.
  const { tab: a } = await host.call('session.tabs.createTerminal', { ...w, targetGroupId: own }), [{ id }] = order()
  assert.notEqual(id, own)
  const { tab: b } = await host.call('session.tabs.createTerminal', { ...w, targetGroupId: own })
  const { tab: c } = await host.call('session.tabs.createTerminal', { ...w, targetGroupId: id, afterTabId: a.parentTabId })
  assert.deepEqual(order(), [{ id, activeTabId: c.parentTabId, tabOrder: [a.parentTabId, c.parentTabId, b.parentTabId] }])
  assert.equal(tabs.list(w).activeGroupId, id)
  await assert.rejects(host.call('session.tabs.createTerminal', { ...w, targetGroupId: { id } }), { code: 'unknown_tab_group' })
  assert.equal(tabs.list(w).tabs.length, 3)
})

test("a split of an agent's tab is a plain shell; the seat ends with the agent's own pane only", async t => {
  const x = await world(t), at = { worktree: 'id:r::/w' }
  const { tab } = await x.tabs.createTerminal({ ...at, agent: 'claude' }), rows = () => x.tabs.list(at).tabs
  const { split: b } = await x.tabs.split({ terminal: tab.terminal, direction: 'vertical' })
  const { split: c } = await x.tabs.split({ terminal: b.handle, direction: 'horizontal' })
  assert.equal(x.created.length, 3)
  for (const spec of x.created.slice(1)) { assert.equal(spec.argv, undefined); assert.equal(spec.env, undefined); assert.equal(spec.labels.murcott_dispatch, undefined) }
  assert.deepEqual(rows().map(r => [r.launchAgent, 'agentStatus' in r]), [['claude', 'agentStatus' in rows()[0]], [undefined, false], [undefined, false]])
  assert.equal(x.agents.seats.seats().length, 1)
  x.close(); await x.open()
  assert.deepEqual(rows().map(r => r.launchAgent), ['claude', undefined, undefined]); assert.equal(x.agents.seats.seats().length, 1)

  const left = [], real = x.agents.left; x.agents.left = id => { left.push(id); return real?.(id) }
  await x.tabs.closeTerminal(c.handle); assert.deepEqual(left, []); assert.equal(rows().length, 2)
  await x.tabs.closeTerminal(tab.terminal); assert.deepEqual(left, [tab.parentTabId])
  assert.deepEqual(rows().map(r => [r.terminal, r.launchAgent]), [[b.handle, undefined]])
})

test('inspectProcess: only the shell, a program in front, an agent, and a backend that does not say', async t => {
  const { terminals, host } = await setup(t), { tab } = await host.call('session.tabs.createTerminal', w)
  const ask = async fact => { terminals.inspect = async () => ({ alive: true, ...fact }); return (await host.call('terminal.inspectProcess', { terminal: tab.terminal, scanChildProcesses: true })).process }
  const shell = { pid: 10, argv: ['/bin/zsh', '-l'], foreground: { pid: 10, name: 'zsh', argv: ['-zsh'], cwd: '/' } }
  const idle = await ask(shell)
  assert.deepEqual([idle.foregroundProcess, idle.hasChildProcesses, idle.childProcessEvidence], ['zsh', false, 'no-children'])
  const e = idle.foregroundProcessEvidence
  assert.deepEqual([e.verdict, e.ptyId, e.ptyIncarnationId], ['unverifiable', tab.terminal, tab.incarnationId])
  assert.ok(e.reason && e.authorityGeneration && Number.isSafeInteger(e.observationEpoch) && Number.isSafeInteger(e.capturedAgeMs) && e.capturedAgeMs >= 0)
  const vim = await ask({ ...shell, foreground: { pid: 11, name: 'vim', argv: ['vim', 'a'], cwd: '/' } })
  assert.deepEqual([vim.foregroundProcess, vim.hasChildProcesses, vim.childProcessEvidence], ['vim', true, 'children'])
  assert.ok(vim.foregroundProcessEvidence.observationEpoch > e.observationEpoch)
  assert.equal((await ask({ ...shell, foreground: { pid: 10, name: 'sleep', argv: ['sleep', '60'], cwd: '/' } })).hasChildProcesses, true, 'exec replaced the shell')
  for (const fact of [{ foreground: null }, { ...shell, foreground: null }, { ...shell, pid: null }, { ...shell, argv: null }]) {
    const p = await ask(fact)
    assert.deepEqual([p.hasChildProcesses, 'childProcessEvidence' in p, 'foregroundProcessEvidence' in p], [null, false, false])
  }
  assert.deepEqual(await ask({ alive: false }), { unavailable: true })

  // An agent is its terminal's own program, so process ids say nothing: it runs as long as the terminal does.
  const x = await world(t), agentHost = mount(x.tabs, { inspect: async () => ({ alive: true, pid: 20, argv: ['/opt/claude'], foreground: { pid: 20, name: 'claude', argv: ['/opt/claude'], cwd: '/' } }) })
  const made = await x.tabs.createTerminal({ worktree: 'id:r::/w', agent: 'claude' })
  const p = (await agentHost.call('terminal.inspectProcess', { terminal: made.tab.terminal })).process
  assert.deepEqual([p.foregroundProcess, p.hasChildProcesses, p.childProcessEvidence], ['claude', true, 'children'])
})
