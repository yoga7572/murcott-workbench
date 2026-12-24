import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { viewerColors } from '../core/pane/colors.mjs'
import { openTabBook } from '../core/pane/tabs.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { mount } from './pane-fixtures/host.mjs'

const light = { colors: { foreground: '#2e3434', background: '#FFFFFF' }, attributes: { cursor: [46, 52, 52] } }
const want = { fg: '#2e3434', bg: '#ffffff', cursor: '#2e3434' }

test('the page\'s report is read, and one that cannot be read is nothing', () => {
  assert.deepEqual(viewerColors(light), want)
  assert.deepEqual(viewerColors({ colors: { foreground: '#123', background: '#abc' } }), { fg: '#112233', bg: '#aabbcc' })
  for (const bad of [undefined, {}, { colors: {} }, { colors: { foreground: 'red', background: '#ffffff' } }, { colors: { foreground: '#ffffff' } }]) {
    assert.equal(viewerColors(bad), null)
  }
  assert.deepEqual(viewerColors({ ...light, attributes: { cursor: [1, 2, 300] } }), { fg: '#2e3434', bg: '#ffffff' })
})

test('the terminals get the page\'s colours, also before the page of the next start has said anything', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pane-colors-')), terminals = backend(), told = []
  terminals.setDisplay = colors => { told.push(colors); return true }
  const open = () => openTabBook({ path: join(dir, 'p.db'), terminals, resolveCwd: async () => dir })
  let b = await open()
  t.after(() => { b.close(); rmSync(dir, { recursive: true, force: true }) })
  assert.deepEqual(told, [], 'nothing is made up while the page has said nothing')
  const h = mount(b, terminals)
  assert.deepEqual(await h.call('terminal.setViewerColors', light), { applied: true })
  assert.deepEqual(await h.call('terminal.setViewerColors', { colors: { background: 'white' } }), { applied: false })
  assert.deepEqual(told, [want])
  b.close(); b = await open()
  assert.deepEqual(told, [want, want])
  const { tab } = await b.createTerminal({ worktree: 'r::/x' })
  assert.equal('terminalTheme' in tab, false, 'the host has no palette of its own')
})

test('a backend that cannot take colours is not reported as if it had', async t => {
  const terminals = backend(), b = await openTabBook({ path: ':memory:', terminals, resolveCwd: async () => '/' })
  t.after(() => b.close())
  assert.deepEqual(await mount(b, terminals).call('terminal.setViewerColors', light), { applied: false })
})
