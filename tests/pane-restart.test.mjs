import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import { restartWorld } from './pane-fixtures/restart.mjs'

const w = { worktree: 'first' }, other = { worktree: 'second' }
const gone = tab => ({ parentTabId: tab.parentTabId, leafId: tab.leafId, ptyId: tab.ptyId,
  terminal: tab.terminal, incarnationId: tab.incarnationId })

test('the same tabs, groups and split return with fresh shells in their own folders', async t => {
  const x = await restartWorld(t), sub = join(x.dir, 'sub')
  await mkdir(sub)
  const { tab: cli } = await x.b.createTerminal({ ...w, agent: 'cli' })
  x.terminals.inspect = async () => ({ alive: true, foreground: { cwd: sub } })
  const { split } = await x.b.split({ terminal: cli.terminal, direction: 'vertical' })
  const { tab: side } = await x.b.createTerminal(w)
  x.b.showChat({ ...w, sessionId: 'thread', title: 'Chat' })
  x.b.setProps({ ...w, tabId: cli.id, customTitle: 'My work', color: '#134680', isPinned: true, viewMode: 'terminal' })
  const target = x.b.list(w).activeGroupId
  x.b.move({ ...w, tabId: side.id, targetGroupId: target, kind: 'split', splitDirection: 'left' })
  x.b.activate({ ...w, tabId: cli.parentTabId, leafId: split.leafId })
  const before = x.b.list(w), rows = before.tabs.filter(p => p.type === 'terminal')
  x.b.updatePaneLayout({ ...w, tabId: cli.id, expandedLeafId: split.leafId, splitRatios: { branch: 0.3 } })
  const layout = x.b.list(w).tabs.find(p => p.id === cli.id).parentLayout
  const handles = rows.map(p => x.b.lookup(p.terminal).handle)
  const plain = x.starts.at(-1)
  x.terminals.handles.clear(); await x.open()
  const after = x.b.list(w)
  assert.deepEqual(after.tabs.map(p => p.id), before.tabs.map(p => p.id))
  assert.deepEqual(after.tabs[0], before.tabs[0])
  assert.deepEqual(after.tabGroups, before.tabGroups); assert.deepEqual(after.tabGroupLayout, before.tabGroupLayout)
  assert.equal(after.activeTabId, before.activeTabId); assert.equal(after.activeGroupId, before.activeGroupId)
  assert.ok(after.snapshotVersion > before.snapshotVersion + 1)
  assert.deepEqual(after.retiredTerminalSurfaces, rows.map(gone))
  const fresh = after.tabs.filter(p => p.type === 'terminal')
  for (const [i, p] of fresh.entries()) {
    const info = x.b.lookup(p.terminal), previous = rows[i]
    for (const key of ['parentTabId','leafId','customTitle','color','isPinned','viewMode','isActive'])
      assert.deepEqual(p[key], previous[key], key)
    for (const key of ['terminal','ptyId','incarnationId']) assert.notEqual(p[key], previous[key], key)
    assert.notEqual(info.handle, handles[i]); assert.equal(info.cwd, p.leafId === split.leafId ? sub : x.dir)
    assert.throws(() => x.b.lookup(previous.terminal), { code: 'terminal_handle_stale' })
    assert.equal(p.launchAgent, undefined); assert.equal(p.agentStatus, undefined)
    const spec = x.starts[3 + i], {labels, ...launch} = spec
    assert.deepEqual(launch, { cwd: info.cwd, cols: plain.cols, rows: plain.rows, argv: plain.argv })
    assert.deepEqual([labels.worktree, labels.parentTabId, labels.leafId], [w.worktree, p.parentTabId, p.leafId])
    if (p.parentTabId === cli.parentTabId) {
      const map = Object.fromEntries(fresh.filter(v => v.parentTabId === p.parentTabId).map(v => [v.leafId, v.ptyId]))
      assert.deepEqual(p.parentLayout, { ...layout, ptyIdsByLeafId: map })
    }
  }
  assert.deepEqual(x.left, [cli.parentTabId]); assert.deepEqual(x.registered.at(-1), []); assert.deepEqual(x.launches, [cli.parentTabId])
  await x.open()
  assert.deepEqual(x.b.list(w), after); assert.equal(x.terminals.handles.size, 3); assert.equal(x.starts.length, 6)
})

test('one surviving terminal in a different workspace means the ended one stays closed', async t => {
  const x = await restartWorld(t), { tab: lost } = await x.b.createTerminal(w)
  const { tab: kept } = await x.b.createTerminal(other)
  x.terminals.handles.get(x.b.lookup(lost.terminal).handle).alive = false
  await x.open()
  assert.deepEqual(x.b.list(w).tabs, []); assert.deepEqual(x.b.list(w).retiredTerminalSurfaces, [gone(lost)])
  assert.deepEqual(x.b.list(other).tabs, [kept]); assert.equal(x.starts.length, 2)
})

test('a missing folder uses the normal workspace fallback; one refused shell costs only its own leaf', async t => {
  const x = await restartWorld(t), sub = join(x.dir, 'removed'); await mkdir(sub)
  const { tab } = await x.b.createTerminal(w)
  x.terminals.inspect = async () => ({ foreground: { cwd: sub } })
  const { split } = await x.b.split({ terminal: tab.terminal })
  const { tab: last } = await x.b.createTerminal(w)
  const before = x.b.list(w).tabs
  await rmdir(sub); x.terminals.handles.clear()
  const create = x.terminals.create
  x.terminals.create = spec => { if (spec.labels.leafId === tab.leafId) throw Error('cannot start'); return create(spec) }
  await x.open()
  const { tabs, retiredTerminalSurfaces } = x.b.list(w)
  assert.deepEqual(tabs.map(p => p.leafId), [split.leafId, last.leafId])
  assert.deepEqual(tabs[0].parentLayout.root, { type: 'leaf', leafId: split.leafId })
  const handle = x.b.lookup(tabs[0].terminal).handle
  assert.equal(x.terminals.handles.get(handle).cwd, x.dir)
  assert.deepEqual(retiredTerminalSurfaces, before.map(gone)); assert.equal(x.terminals.handles.size, 2)
})

test('after a host stops between launch and commit, it adopts that shell and finishes the other workspace', async t => {
  const x = await restartWorld(t), old = []
  for (const where of [w, w, other]) old.push((await x.b.createTerminal(where)).tab)
  x.terminals.handles.clear()
  const create = x.terminals.create
  let stop = false
  x.terminals.create = async spec => {
    const made = await create(spec)
    if (spec.labels.parentTabId === old[1].parentTabId) stop = true
    return made
  }
  await assert.rejects(x.open({ ids: () => { if (stop) throw Error('host stopped'); return x.opts.ids() } }), /host stopped/)
  assert.equal(x.terminals.handles.size, 2)
  const partial = [...x.terminals.handles.keys()]
  await x.open()
  const rows = [...x.b.list(w).tabs, ...x.b.list(other).tabs]
  assert.deepEqual(rows.map(p => p.id), old.map(p => p.id))
  assert.deepEqual(rows.slice(0, 2).map(p => x.b.lookup(p.terminal).handle), partial)
  assert.deepEqual(rows.map(p => x.b.lookup(p.terminal).handle), [...x.terminals.handles.keys()])
  assert.equal(x.starts.length, 6)
  const after = x.b.listAll(); await x.open(); assert.deepEqual(x.b.listAll(), after)
})

test('a lost create reply is recovered by its own label, not a stray with the same pane ids', async t => {
  const x = await restartWorld(t), { tab } = await x.b.createTerminal(w)
  x.terminals.handles.clear()
  const stray = await x.terminals.create(x.starts[0])
  const create = x.terminals.create
  x.terminals.create = async spec => { await create(spec); throw Error('reply lost') }
  await x.open()
  const [back] = x.b.list(w).tabs
  assert.equal(back.id, tab.id); assert.notEqual(x.b.lookup(back.terminal).handle, stray.handle)
  assert.deepEqual((await x.b.inventory()).filter(x => x.stray).map(x => x.handle), [stray.handle])
  assert.equal(x.starts.length, 3)
})
