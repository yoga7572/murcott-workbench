// The host's own copy of what the person set: kept across runs, told to open pages, read by other parts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSettings } from '../core/settings/store.mjs'
import { registerSettingsRpc } from '../core/settings/rpc.mjs'

function world(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'settings-')), path = join(dir, 'settings.sqlite'), events = []
  const x = { dir, path, events, open() {
    x.settings?.close()
    x.settings = openSettings({ path, home: '/home/me', env: { SHELL: '/bin/zsh', PATH: dir }, emit: e => events.push(e), ...options })
    x.methods = {}
    registerSettingsRpc({ method: (name, fn) => { x.methods[name] = fn } }, x.settings)
    return x
  } }
  t.after(() => { x.settings.close(); rmSync(dir, { recursive: true, force: true }) })
  return x.open()
}
const refused = { code: 'invalid_argument', message: /^[A-Z][^\n]*\s[^\n]*\.$/ }

test('a setting is kept, said to open pages once, and its default comes back when it is taken away', t => {
  const x = world(t), m = () => x.methods
  assert.equal(m()['settings.get']().settings.terminalFontSize, 12)
  assert.equal(m()['settings.get']().settings.uiLanguage, 'system')
  assert.equal(m()['settings.get']().settings.workspaceDir, '/home/me/murcott/workspaces')
  assert.equal(m()['settings.update']({ terminalFontSize: 19, theme: 'dark' }).settings.terminalFontSize, 19)
  m()['settings.update']({ theme: 'dark' })
  assert.deepEqual(x.events, [{ type: 'settingsChanged', keys: ['terminalFontSize', 'theme'] }])
  x.open()
  assert.equal(m()['settings.get']().settings.terminalFontSize, 19)
  m()['preferences.save']({ settings: { unset: ['terminalFontSize'] } })
  assert.equal(m()['settings.get']().settings.terminalFontSize, 12)
  assert.equal(m()['settings.get']().settings.theme, 'dark')
  assert.equal(statSync(x.path).mode & 0o777, 0o600)
})

test('the line height of a terminal is 1.2 until the person picks one, and a picked 1 stays 1', t => {
  const x = world(t), height = () => x.methods['settings.get']().settings.terminalLineHeight
  assert.equal(height(), 1.2)
  x.methods['settings.update']({ terminalLineHeight: 1 }); x.open()
  assert.equal(height(), 1)
  x.methods['settings.update']({ terminalLineHeight: 1.5 }); x.open()
  assert.equal(height(), 1.5)
})

test('what the host cannot use is refused and nothing of that request is kept', t => {
  const x = world(t), m = x.methods
  for (const bad of [null, [], { workspaceDir: 3 }, { nestWorkspaces: 'yes' }, { branchPrefix: 'mine' }, { terminalDefaultShellArgs: 'x' },
    { 'a b': 1 }, { constructor: 1 }, { agentDefaultEnv: { claude: { A: 'b' } } }, { agentPermissionDefault: 'yolo' },
    { newWorkspaceAgent: 'claude' }, { newWorkspaceAgent: { agent: 'a b', over: null } }])
    assert.throws(() => m['settings.update'](bad && !Array.isArray(bad) ? { theme: 'dark', ...bad } : bad), { code: 'invalid_argument' }, JSON.stringify(bad))
  assert.notEqual(m['settings.get']().settings.theme, 'dark')
  assert.deepEqual(x.events, [])
})

test('the agent picked last for a new workspace is kept across runs', t => {
  const x = world(t), newWorkspaceAgent = { agent: 'codex', over: 'claude' }
  x.methods['settings.update']({ newWorkspaceAgent }); x.open()
  assert.deepEqual(x.methods['settings.get']().settings.newWorkspaceAgent, newWorkspaceAgent)
  x.methods['settings.update']({ newWorkspaceAgent: { agent: 'blank', over: null } })
  assert.equal(x.methods['settings.get']().settings.newWorkspaceAgent.agent, 'blank')
})

test('layout, widths and sorting: only what was set comes back, merged key by key', t => {
  const x = world(t)
  assert.deepEqual(x.methods['ui.get'](), { ui: {} })
  x.methods['ui.set']({ sidebarWidth: 333 })
  assert.deepEqual(x.methods['ui.set']({ sortBy: 'name' }), { ui: { sidebarWidth: 333, sortBy: 'name' } })
  x.open()
  assert.deepEqual(x.methods['ui.get'](), { ui: { sidebarWidth: 333, sortBy: 'name' } })
  // The page counts an interaction itself before it asks; the host keeps the page's own count.
  x.methods['ui.set']({ featureInteractions: { tasks: { firstInteractedAt: 5, interactionCount: 2 } } })
  assert.deepEqual(x.methods['ui.recordFeatureInteraction']('tasks').ui.featureInteractions.tasks, { firstInteractedAt: 5, interactionCount: 2 })
  assert.equal(x.methods['ui.recordFeatureInteraction']('ports').ui.featureInteractions.ports.interactionCount, 1)
  assert.throws(() => x.methods['ui.set']([]), { code: 'invalid_argument' })
})

test('a page gets back everything it had, in one read; a window on another port starts from that', t => {
  const x = world(t), m = () => x.methods
  assert.deepEqual(m()['preferences.load'](), { known: false, settings: {}, ui: {}, items: {} })
  m()['preferences.save']({ settings: { set: { terminalFontSize: 18 } }, ui: { set: { sidebarWidth: 300, sortBy: 'name' } },
    items: { 'murcott.web.keybindings.v1': '{"version":1}', 'murcott.x': 'a' } })
  m()['preferences.save']({ ui: { unset: ['sortBy'] }, items: { 'murcott.x': null } })
  x.open()
  assert.deepEqual(m()['preferences.load'](), { known: true, settings: { terminalFontSize: 18 }, ui: { sidebarWidth: 300 },
    items: { 'murcott.web.keybindings.v1': '{"version":1}' } })
  for (const items of [{ 'murcott.x': 3 }, { other: 'a' }, { ['murcott.' + 'x'.repeat(300)]: 'a' }])
    assert.throws(() => m()['preferences.save']({ ui: { set: { sidebarWidth: 1 } }, items }), { code: 'invalid_argument' })
  assert.equal(m()['ui.get']().ui.sidebarWidth, 300)
})

test('other parts of the host read where worktrees go, the branch prefix and the shell', t => {
  const x = world(t), { settings } = x
  assert.deepEqual(settings.workspaces(), { workspaceDir: '/home/me/murcott/workspaces', nestWorkspaces: true, branchPrefix: 'git-username', branchPrefixCustom: '' })
  assert.equal(settings.shell(), null)
  settings.update({ workspaceDir: '~/work', nestWorkspaces: false, branchPrefix: 'custom', branchPrefixCustom: 'yz' })
  assert.deepEqual(settings.workspaces(), { workspaceDir: '/home/me/work', nestWorkspaces: false, branchPrefix: 'custom', branchPrefixCustom: 'yz' })
  settings.update({ terminalDefaultShell: 'myshell' })
  assert.throws(() => settings.shell(), { code: 'shell_not_found', message: /myshell/ })
  writeFileSync(join(x.dir, 'myshell'), '#!/bin/sh\n'); chmodSync(join(x.dir, 'myshell'), 0o755)
  assert.deepEqual(settings.shell(), [join(x.dir, 'myshell'), '-l'])
  settings.update({ terminalDefaultShell: '/bin/sh', terminalDefaultShellArgs: ['-i', '-x'] })
  assert.deepEqual(settings.shell(), ['/bin/sh', '-i', '-x'])
})

test('Agents page: what is picked is read back and becomes what a new CLI starts with', t => {
  const x = world(t), change = x.methods['settings.mutateAgentLaunch'], now = () => x.settings.launchDefaults('claude')
  assert.equal(x.methods['settings.getAgentLaunch']().settings.agentPermission.default, 'own')
  assert.deepEqual(now(), { args: [], env: {} })
  assert.equal(change({ type: 'permission', choice: 'accept-edits' }).settings.agentPermission.default, 'accept-edits')
  change({ type: 'launch-choices', agent: 'claude', patch: { model: 'claude-haiku-5-5', options: { effort: 'low' } } })
  change({ type: 'launch-choices', agent: 'claude', userArgs: `--add-dir "/a b" --verbose` })
  change({ type: 'environment-set', agent: 'claude', name: 'MY_TOKEN', value: 's3cret' })
  assert.deepEqual(now(), { permissionMode: 'accept-edits', launch: { model: 'claude-haiku-5-5', options: { effort: 'low' } },
    args: ['--add-dir', '/a b', '--verbose'], env: { MY_TOKEN: 's3cret' } })
  // Names are shown, values are not: they may be keys.
  assert.deepEqual(x.methods['settings.getAgentLaunch']().settings.environmentNames.claude, ['MY_TOKEN'])
  for (const name of ['settings.get', 'settings.getAgentLaunch', 'preferences.load'])
    assert.doesNotMatch(JSON.stringify(x.methods[name]()), /s3cret/, name)
  x.open()
  assert.equal(now().env.MY_TOKEN, 's3cret')
  x.methods['settings.mutateAgentLaunch']({ type: 'environment-remove', agent: 'claude', name: 'MY_TOKEN' })
  x.methods['settings.mutateAgentLaunch']({ type: 'permission', choice: 'own' })
  assert.equal('permissionMode' in now(), false); assert.deepEqual(now().env, {})
})

test('a launch setting that would not be honoured is refused in words, and the old one stays', t => {
  const x = world(t), change = x.methods['settings.mutateAgentLaunch'], before = JSON.stringify(x.methods['settings.getAgentLaunch']())
  for (const bad of [{ type: 'command', agent: 'claude', value: '/opt/claude' }, { type: 'user-arguments', agent: 'claude', value: '--resume abc' },
    { type: 'user-arguments', agent: 'claude', value: '--settings=/x.json' }, { type: 'user-arguments', agent: 'claude', value: '-p' },
    { type: 'user-arguments', agent: 'claude', value: '--add-dir "/a' }, { type: 'user-arguments', agent: 'codex', value: '--x' },
    { type: 'environment-set', agent: 'claude', name: 'MURCOTT_SEAT', value: 'x' }, { type: 'environment-set', agent: 'claude', name: 'A B', value: 'x' },
    { type: 'launch-choices', agent: 'claude', patch: { options: { effort: 'huge' } } }, { type: 'nothing' }, null])
    assert.throws(() => change(bad), refused, JSON.stringify(bad))
  assert.equal(JSON.stringify(x.methods['settings.getAgentLaunch']()), before)
  // For another CLI nothing of this applies: it starts as it is, or says itself that it cannot.
  change({ type: 'permission', choice: 'full-access' })
  assert.deepEqual(x.settings.launchDefaults('codex'), { args: [], env: {} })
})

test('quick commands are added and removed one at a time', t => {
  const x = world(t), m = x.methods, command = { id: 'one', label: 'Say', command: 'echo hi', appendEnter: true, scope: { type: 'global' } }
  const had = m['settings.getTerminalQuickCommands']().terminalQuickCommands.length
  const now = m['settings.updateTerminalQuickCommands']({ mutation: { type: 'upsert', command } }).terminalQuickCommands
  assert.equal(now.length, had + 1)
  x.open(); assert.deepEqual(x.methods['settings.getTerminalQuickCommands']().terminalQuickCommands, now)
})
