// Cases found by an independent review of tests/pane-replace.test.mjs and typed-cli.test.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { replacementWorld } from './pane-fixtures/replacement.mjs'
import { typedCli } from '../core/terminal/running.mjs'

test('renewing an idle seat does not terminate an unrelated foreground editor in its own pane', async t => {
  const w = await replacementWorld(t)
  await w.hook('SessionStart')
  const [handle] = w.x.live.keys()
  w.x.facts.set(handle, { pid: 10, argv: ['sh'], foreground: { pid: 11, argv: ['editor'] } })
  w.x.processes = [{ pid: 10, ppid: 1, pgid: 10, name: 'sh' },
    { pid: 11, ppid: 10, pgid: 11, name: 'editor' }]
  await w.x.chats.permissionOf(w.sessionId).change('ask')
  assert.ok(w.x.live.has(handle), 'the editor is still running')
})

test('a split with unavailable process evidence is not destroyed during a permission change', async t => {
  const w = await replacementWorld(t)
  await w.hook('SessionStart')
  const { split } = await w.x.book.split({ terminal: w.tabs()[0].terminal })
  const { handle } = w.x.book.lookup(split.handle)
  assert.ok(w.x.live.has(handle))
  await w.x.chats.permissionOf(w.sessionId).change('ask')
  assert.ok(w.x.live.has(handle), 'alive without foreground evidence is not an empty shell')
})

test('an end hook with a still-live CLI does not start a second CLI on the same conversation', async t => {
  const w = await replacementWorld(t)
  await w.hook('SessionStart')
  const [old] = w.x.live.keys()
  w.x.facts.set(old, { pid: 10, argv: ['sh'], foreground: { pid: 11, argv: ['claude'] } })
  w.x.processes = [{ pid: 10, ppid: 1, pgid: 10, name: 'sh' },
    { pid: 11, ppid: 10, pgid: 11, name: 'claude' }]
  await w.hook('SessionEnd', { reason: 'other' })
  await w.x.chats.open({ botId: w.bot.id })
  assert.equal(w.x.live.size, 1, 'there is only one live CLI terminal')
})

test('the first publication of the replacement includes the predecessor custom title', async t => {
  const w = await replacementWorld(t)
  await w.hook('SessionStart')
  const snapshots = []
  const stop = w.x.book.subscribe(w.where, () => {
    const next = w.tabs().find(p => p.parentTabId !== w.old)
    if (next) snapshots.push(next.customTitle)
  })
  t.after(stop)
  await w.x.chats.permissionOf(w.sessionId).change('ask')
  assert.equal(snapshots[0], w.props.customTitle)
})

test('keeping a busy predecessor does not erase an explicit edit to the successor', async t => {
  const w = await replacementWorld(t)
  const [handle, spec] = [...w.x.live][0]
  await w.end()
  w.x.live.set(handle, spec)
  w.x.facts.set(handle, { pid: 10, argv: ['sh'], foreground: { pid: 11, argv: ['editor'] } })
  let edited = false
  const stop = w.x.book.subscribe(w.where, () => {
    const next = w.tabs().find(p => p.parentTabId !== w.old)
    if (next && !edited) {
      edited = true
      w.x.book.setProps({ ...w.where, tabId: next.parentTabId, color: '#998811' })
    }
  })
  t.after(stop)
  const { kept } = await w.x.chats.chatOf(w.sessionId).reopen()
  assert.ok(edited && kept)
  assert.equal(w.tabs().find(p => p.parentTabId !== w.old).color, '#998811')
})

const shell = { pid: 10, ppid: 1, pgid: 10, name: 'sh' }
const foreground = (...argv) => ({ alive: true, pid: 10, argv: ['sh'], foreground: { pid: 20, argv } })
test('a document path supplied to an editor does not identify the editor as a CLI', () => {
  assert.equal(typedCli(foreground('editor', '/work/codex/notes.md'),
    [shell, { pid: 20, ppid: 10, pgid: 20, name: 'editor' }]), false)
})

test('a process scan that missed the foreground runner gives no evidence against a CLI', () => {
  assert.equal(typedCli(foreground('node', 'main.js'), [shell]), null)
})
