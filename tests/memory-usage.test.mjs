// The resource panel shows what really runs here: this host, its window and its terminals.
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseUsage, readUsage, takeSnapshot } from '../core/desk/memory.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { assemble } from '../core/rpc/assemble.mjs'

const KB = 1024
const ps = `
    1     0   0.0   9000 /sbin/launchd
   10     1   2.0   1000 /x/Electron.app/Contents/MacOS/Electron
   11    10   3.0   2000 /x/Electron Helper (Renderer).app/Contents/MacOS/Electron Helper (Renderer)
   12    10   0.5    400 /x/Electron Helper (GPU).app/Contents/MacOS/Electron Helper (GPU)
   20    10   1.5    600 node
   30     1   0.0     50 terminal-backend
   31    30   0.0    100 -zsh
   32    31   9.0   5000 claude
   33    32   1.0    700 node
   40    30   0.0    100 -zsh
   99     1  50.0  90000 /Applications/Else.app/Contents/MacOS/Else
`
const usage = async () => parseUsage(ps)
const terminals = async () => [
  { worktree: 'r::/w', parent: 'tab', leaf: 'leaf', ptyId: 'pty-1', pid: 31 },
  { worktree: 'r::/w', parent: 'tab', leaf: 'other', ptyId: 'pty-2', pid: 40 },
  { worktree: 'r::/gone', parent: 'tab2', leaf: 'l', ptyId: 'pty-3', pid: null }]
const placeOf = id => id === 'r::/w' ? { name: 'main', repoId: 'r', repoName: 'shop' } : null

test('the window, the host and each terminal with what it started are counted once, and nothing else is', async () => {
  const s = await takeSnapshot({ usage, terminals, placeOf, self: 20, parent: 10, clock: () => 5 })
  assert.deepEqual([s.app.main.memory, s.app.renderer.memory, s.app.other.memory, s.app.memory].map(n => n / KB), [1000, 2000, 1000, 4000])
  assert.equal(s.worktrees.length, 1)
  const [w] = s.worktrees
  assert.deepEqual([w.worktreeId, w.worktreeName, w.repoId, w.repoName, w.memory / KB, w.cpu], ['r::/w', 'main', 'r', 'shop', 5900, 10])
  assert.deepEqual(w.sessions.map(x => [x.sessionId, x.paneKey, x.pid, x.memory / KB]), [['pty-1', 'tab:leaf', 31, 5800], ['pty-2', 'tab:other', 40, 100]])
  assert.deepEqual([s.unattributedTerminalCount, s.totalMemory / KB, s.totalCpu, s.collectedAt], [1, 9900, 17, 5])
})

test('a host started by hand counts itself, not the shell it was started from', async () => {
  const s = await takeSnapshot({ usage, self: 33, parent: 32 })
  assert.deepEqual([s.app.memory / KB, s.app.main.memory / KB, s.app.renderer.memory], [700, 700, 0])
  await assert.rejects(takeSnapshot({ usage: async () => null }), { code: 'usage_unavailable' })
})

test('the system is asked for names and numbers only, never for arguments', async () => {
  const me = (await readUsage()).find(p => p.pid === process.pid)
  assert.ok(me.memory > 1024 * 1024)
  assert.doesNotMatch(me.name, /memory-usage/)
})

test('the panel is answered by this host, with none of the example projects', async t => {
  const host = createRpcHost({ runtimeId: 'r' }), made = await assemble(host, { env: { MURCOTT_TERMINALS: 'echo' } }), got = []
  t.after(() => made.close())
  const page = host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
  await page.onText(JSON.stringify({ id: '1', method: 'diagnostics.memory', params: { includeAgents: true } }))
  assert.deepEqual([got[0]._meta.source, got[0].result.worktrees], ['real', []])
  assert.ok(got[0].result.app.memory > 0)
})
