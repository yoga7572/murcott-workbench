// What was set on the Agents and Terminal pages reaches the program a new tab starts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { openTabBook } from '../core/pane/tabs.mjs'
import { openSettings } from '../core/settings/store.mjs'
import { world } from './agent-fixtures/world.mjs'

const ask = { worktree: 'id:r::/w', agent: 'claude' }

test('a CLI opened in a worktree starts with the launch settings; back on the defaults it starts bare', async t => {
  const settings = openSettings({ path: ':memory:' }), x = await world(t, { tabs: { launchDefaults: settings.launchDefaults } })
  const argv = async (params = ask, more) => { await x.tabs.createTerminal(params, more); return x.created.at(-1).argv.slice(3) }
  assert.deepEqual(await argv(), [])
  settings.mutateAgentLaunch({ type: 'permission', choice: 'accept-edits' })
  settings.mutateAgentLaunch({ type: 'launch-choices', agent: 'claude', patch: { model: 'claude-haiku-5-5', options: { effort: 'low' } } })
  settings.mutateAgentLaunch({ type: 'launch-choices', agent: 'claude', userArgs: '--add-dir "/a b"' })
  settings.mutateAgentLaunch({ type: 'environment-set', agent: 'claude', name: 'MY_VAR', value: 'here' })
  assert.deepEqual(await argv({ ...ask, agentPrompt: 'hi' }),
    ['--model', 'claude-haiku-5-5', '--effort', 'low', '--permission-mode', 'acceptEdits', '--add-dir', '/a b', '--', 'hi'])
  const { env } = x.created.at(-1)
  assert.equal(env.MY_VAR, 'here'); assert.ok(env.MURCOTT_SEAT)
  // A bot or a room member brings its own picks, and none is a pick too.
  assert.deepEqual(await argv(ask, { start: { after: null } }), [])
  assert.equal('MY_VAR' in x.created.at(-1).env, false)
  settings.mutateAgentLaunch({ type: 'permission', choice: 'own' })
  assert.equal((await argv()).includes('--permission-mode'), false)
})

test('a closed CLI tab that is opened again starts with the launch settings too', async t => {
  const settings = openSettings({ path: ':memory:' }), x = await world(t, { tabs: { launchDefaults: settings.launchDefaults } })
  t.after(() => settings.close())
  settings.mutateAgentLaunch({ type: 'permission', choice: 'accept-edits' })
  settings.mutateAgentLaunch({ type: 'environment-set', agent: 'claude', name: 'MY_VAR', value: 'here' })
  const { tab } = await x.tabs.createTerminal(ask), first = x.created.at(-1)
  await x.tabs.closeTab({ worktree: ask.worktree, tabId: tab.parentTabId })
  assert.equal((await x.tabs.reopen({ worktree: ask.worktree })).reopened, true)
  const again = x.created.at(-1)
  assert.notEqual(again, first)
  assert.deepEqual([again.argv.slice(-2), again.env.MY_VAR], [['--permission-mode', 'acceptEdits'], 'here'])
})

test('a plain terminal opens the shell that was chosen, in a new tab and in a split one', async t => {
  const settings = openSettings({ path: ':memory:' }), made = []
  const book = await openTabBook({ path: ':memory:', shell: settings.shell, resolveCwd: () => '/',
    terminals: { list: async () => [], async create(spec) { made.push(spec.argv); return { handle: 't' + made.length } } } })
  t.after(() => { book.close(); settings.close() })
  const { tab } = await book.createTerminal({ worktree: 'id:r::/w' })
  settings.update({ terminalDefaultShell: '/bin/sh', terminalDefaultShellArgs: [] })
  await book.createTerminal({ worktree: 'id:r::/w' })
  await book.split({ terminal: tab.terminal, direction: 'horizontal' })
  assert.deepEqual(made, [undefined, ['/bin/sh'], ['/bin/sh']])
  // A program of the host's own (a setup script) is not put into that shell.
  await book.createTerminal({ worktree: 'id:r::/w', title: 'Setup' }, { run: { argv: ['/bin/sh', 'setup'] } })
  assert.deepEqual(made.at(-1), ['/bin/sh', 'setup'])
  settings.update({ terminalDefaultShell: '/no/such/shell' })
  await assert.rejects(book.createTerminal({ worktree: 'id:r::/w' }), { code: 'shell_not_found' })
})
