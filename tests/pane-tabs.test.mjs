import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openTabBook } from '../core/pane/tabs.mjs'
import { backend } from './pane-fixtures/backend.mjs'

const w = { worktree: 'id:demo::/example' }
const setup = (terminals, path = ':memory:') => openTabBook({ path, terminals, clock: () => 17, resolveCwd: () => '/fixture' })
test('file survives restart with same handle, layout and version; reconciliation removes only dead backend entries', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pane-book-'))
  t.after(() => rm(dir, { recursive:true, force:true }))
  const path = join(dir, 'book.sqlite'), terminals = backend()
  let b = await setup(terminals, path)
  const { tab } = await b.createTerminal(w)
  const { tab: other } = await b.createTerminal(w)
  const { split } = await b.split({ terminal: tab.terminal, direction:'horizontal' })
  const root = { type:'split', direction:'horizontal', ratio:0.25, first:{type:'leaf',leafId:tab.leafId}, second:{type:'leaf',leafId:split.leafId} }
  b.updatePaneLayout({ ...w, tabId: tab.id, root, expandedLeafId:split.leafId, chatLeafId:null })
  const before = b.list(w)
  b.close(); b = await setup(terminals,path)
  assert.deepEqual(b.list(w), before)
  const lost = b.lookup(other.terminal).handle
  b.close(); terminals.handles.delete(lost); b = await setup(terminals,path)
  t.after(() => b.close())
  const now = b.list(w)
  assert.deepEqual(now.tabs.map(t => t.terminal), [tab.terminal, split.handle])
  assert.deepEqual(now.tabs[0].parentLayout.root, root)
  assert.equal(now.snapshotVersion, before.snapshotVersion + 1)
  assert.notEqual(now.publicationEpoch, before.publicationEpoch)
  assert.deepEqual(terminals.killed, [])
})

test('concurrent creates survive; subscriptions start with snapshot(s), revisions rise only in affected workspace', async t => {
  const terminals = backend(), b = await setup(terminals)
  t.after(() => b.close())
  const local = [], all = []
  const stop = b.subscribe(w, e => local.push(e)); b.subscribeAll(e => all.push(e))
  // Named, so they are two tabs a person asked for; two bare requests for a workspace's first
  // terminal are one (tests/pane-first-terminal.test.mjs).
  const [a, c] = await Promise.all([b.createTerminal({...w, title:'one'}), b.createTerminal({...w, title:'two'})])
  await b.createTerminal({worktree:'id:second'})
  assert.notEqual(a.tab.terminal, c.tab.terminal)
  assert.equal(b.list(w).tabs.length, 2)
  b.activate({...w, tabId:a.tab.parentTabId, leafId:a.tab.leafId})
  const p = b.resolvePane({ worktreeId: w.worktree, paneKey:a.tab.parentTabId + ':' + a.tab.leafId }).terminal
  assert.equal(p.handle,a.tab.terminal)
  assert.deepEqual(local.map(e => [e.type,e.snapshotVersion]), [['snapshot',0],['updated',1],['updated',2],['updated',3]])
  assert.equal(new Set(local.map(e => e.publicationEpoch)).size, 4)
  assert.deepEqual(all.map(e => e.type), ['snapshots','updated','updated','updated','updated'])
  stop(); await b.closeTab({...w,tabId:a.tab.id})
  assert.equal(local.length,4); assert.equal(b.list(w).activeTabId,c.tab.id); assert.equal(terminals.killed.length,1)
  assert.deepEqual(b.resolvePane({worktreeId:'second', paneKey:p.tabId+':'+p.leafId}), {terminal:null})
})
