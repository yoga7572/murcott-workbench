import test from 'node:test'
import assert from 'node:assert/strict'
import { openTabBook } from '../core/pane/tabs.mjs'

function slowTerminals() {
  let n = 0
  return { made: () => n, list: async () => [], kill: async () => {},
    async create() { await new Promise(r => setTimeout(r, 20)); return { handle: 'h' + ++n } } }
}

test('two requests at once for the first terminal of a workspace give one tab', async () => {
  const terminals = slowTerminals()
  const tabs = await openTabBook({ path: ':memory:', terminals, resolveCwd: async () => '/w' })
  const ask = { worktree: 'id:r::/w', activate: false, select: true, navigation: 'caller' }
  const [a, b] = await Promise.all([tabs.createTerminal(ask), tabs.createTerminal({ ...ask })])
  assert.equal(terminals.made(), 1)
  assert.equal(a.tab.id, b.tab.id)
  assert.equal(tabs.list({ worktree: 'id:r::/w' }).tabs.length, 1)
  // Once the workspace has a tab, asking again is a person asking for another one.
  await Promise.all([tabs.createTerminal(ask), tabs.createTerminal(ask)])
  assert.equal(tabs.list({ worktree: 'id:r::/w' }).tabs.length, 3)
  tabs.close()
})
