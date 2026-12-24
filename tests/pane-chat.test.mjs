import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTabBook } from '../core/pane/tabs.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { mount } from './pane-fixtures/host.mjs'

const w = { worktree: 'folder:3f0c' }, id = 'agent-session:s1'
async function book(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pane-chat-')), terminals = backend()
  const x = { terminals, async open() { x.b = await openTabBook({ path: join(dir, 'p.db'), terminals, resolveCwd: async () => dir, ...options }) } }
  await x.open()
  t.after(() => { x.b.close(); rmSync(dir, { recursive: true, force: true }) })
  return x
}
const look = b => { const s = b.list(w); return { tabs: s.tabs.map(x => x.parentTabId ?? x.id), active: s.activeTabId, type: s.activeTabType, groups: s.tabGroups } }
const show = b => b.showChat({ ...w, sessionId: 's1', title: 'Ada', agent: 'claude' })

test('a chat stands beside the terminals, can be selected, and is there after a restart', async t => {
  const x = await book(t)
  const { tab: a } = await x.b.createTerminal(w)
  show(x.b)
  const { activeGroupId } = x.b.list(w)
  assert.deepEqual(look(x.b), { tabs: [id, a.parentTabId], active: a.id, type: 'terminal',
    groups: [{ id: activeGroupId, activeTabId: a.parentTabId, tabOrder: [id, a.parentTabId] }] })
  const snap = x.b.activate({ ...w, tabId: id, navigation: 'caller' })
  assert.deepEqual([snap.activeTabId, snap.activeTabType, snap.activeGroupId, snap.tabGroups[0].activeTabId], [id, 'agent-session', activeGroupId, id])
  assert.deepEqual(snap.tabs.map(x => x.isActive), [true, false])
  const { snapshotVersion } = snap
  show(x.b); x.b.activate({ ...w, tabId: id })
  assert.equal(x.b.list(w).snapshotVersion, snapshotVersion, 'nothing changed, nothing said')
  x.b.close(); await x.open()
  assert.deepEqual([look(x.b).tabs, look(x.b).active], [[id, a.parentTabId], id])
  const { tab: c } = await x.b.createTerminal({ ...w, afterTabId: id, select: false })
  assert.deepEqual(look(x.b).tabs, [id, c.parentTabId, a.parentTabId])
})

test('closing the chat ends no program; closing the terminal leaves the chat', async t => {
  const x = await book(t)
  const { tab: a } = await x.b.createTerminal(w)
  show(x.b); x.b.activate({ ...w, tabId: id })
  assert.equal((await x.b.closeTab({ ...w, tabId: id, reason: 'user' })).closed, true)
  assert.deepEqual([look(x.b).tabs, look(x.b).active, x.terminals.killed], [[a.parentTabId], a.id, []])
  await assert.rejects(x.b.closeTab({ ...w, tabId: id }), { code: 'tab_not_found' })
  assert.throws(() => x.b.activate({ ...w, tabId: id }), { code: 'tab_not_found' })
  show(x.b)
  await x.b.closeTab({ ...w, tabId: a.parentTabId })
  assert.deepEqual([look(x.b).tabs, look(x.b).active, look(x.b).type], [[id], id, 'agent-session'])
  // A restart with no terminal left keeps it too.
  x.b.close(); await x.open()
  assert.deepEqual(look(x.b).tabs, [id])
  x.b.hideChat({ ...w, sessionId: 's1' })
  assert.deepEqual([look(x.b).tabs, look(x.b).active], [[], null])
})

test('a request cannot make a chat tab', async t => {
  const x = await book(t)
  await mount(x.b, x.terminals).call('session.tabs.createTerminal', { ...w, chat: { sessionId: 's9', title: 'x', agent: 'claude' } })
  assert.deepEqual(x.b.list(w).tabs.map(t => t.type), ['terminal'])
})

test('a folder workspace goes by its name, also tabs written down before; the person\'s own title wins', async t => {
  const names = new Map(), x = await book(t, { nameOf: key => names.get(key) ?? null })
  await x.b.createTerminal(w)
  await x.b.createTerminal({ worktree: 'repo::/tmp/thing' })
  const titles = (at = w) => x.b.list(at).tabs.map(t => t.title)
  assert.deepEqual(titles(), ['folder:3f0c'])
  names.set(w.worktree, 'Ada')
  await x.b.createTerminal({ ...w, title: 'build' })
  assert.deepEqual([titles(), titles({ worktree: 'repo::/tmp/thing' })], [['Ada', 'build'], ['thing']])
  const { snapshotVersion } = x.b.list(w)
  x.b.renamed(w); x.b.renamed({ worktree: 'folder:none' })
  assert.deepEqual([x.b.list(w).snapshotVersion, x.b.list({ worktree: 'folder:none' }).snapshotVersion], [snapshotVersion + 1, 0])
})
