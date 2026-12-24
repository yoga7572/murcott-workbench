// Making a workspace and taking it away again: shared paths, branch names, a fresh starting point,
// and what becomes of the branch. Remotes here are bare repositories next to the project.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { agentWish } from '../core/repo/first-tabs.mjs'
import { openSettings } from '../core/settings/store.mjs'
import { shareInto, unshare } from '../core/repo/shared-paths.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t, { settings = {}, ...options } = {}) {
  const place = scratch(t), root = place.repository('shop')
  const page = projects(t, place, { workspaces: () => settings, ...options })
  const { repo } = await page.ask('repo.add', { path: root })
  const create = (name, more) => page.ask('worktree.create', { repo: repo.id, name, ...more })
  const rm = (worktree, more) => page.ask('worktree.rm', { worktree: 'id:' + worktree.id, ...more })
  const commit = (at, file, text = file) => { place.write(path.join(at, file), text); place.git(at, 'add', '.'); place.git(at, 'commit', '-qm', file) }
  const has = branch => place.git(root, 'branch', '--list', branch) !== ''
  return { place, root, page, repo, create, rm, commit, has, set: updates => page.ask('repo.update', { repo: repo.id, updates }) }
}
/** The project gets a remote `origin` whose main is one commit ahead of what is known here. */
function withRemote({ place, root, commit }) {
  const bare = place.repository('origin.git', { bare: true })
  place.git(root, 'remote', 'add', 'origin', bare)
  place.git(root, 'push', '-q', '-u', 'origin', 'main')
  place.git(root, 'remote', 'set-head', 'origin', 'main')
  const other = path.join(place.dir, 'other')
  place.git(place.dir, 'clone', '-q', bare, other)
  place.git(other, 'config', 'user.name', 'O'); place.git(other, 'config', 'user.email', 'o@example.invalid')
  commit(other, 'newer.txt'); place.git(other, 'push', '-q')
  return bare
}

test('shared paths are in the new workspace, as a copy of its own where that costs nothing', async t => {
  const { place, root, create, rm, set } = await opened(t)
  place.write(root + '/node_modules/dep/index.js', 'dep\n'); place.write(root + '/.env', 'A=1\n')
  place.write(root + '/.gitignore', 'node_modules/\n.env\n'); place.git(root, 'add', '.gitignore'); place.git(root, 'commit', '-qm', 'ignore')
  await set({ symlinkPaths: ['node_modules/', '.env', 'a.txt', 'none-such', '../other', '.git/hooks'] })
  const { worktree, warning } = await create('one')
  assert.equal(readFileSync(worktree.path + '/node_modules/dep/index.js', 'utf8'), 'dep\n')
  assert.equal(readFileSync(worktree.path + '/.env', 'utf8'), 'A=1\n')
  assert.match(warning, /none-such was not shared: the project folder has none/)
  assert.match(warning, /\.\.\/other was not shared/)
  assert.match(warning, /\.git\/hooks was not shared: it belongs to git/)
  if (process.platform === 'darwin') {
    writeFileSync(worktree.path + '/node_modules/dep/index.js', 'changed\n')
    assert.equal(readFileSync(root + '/node_modules/dep/index.js', 'utf8'), 'dep\n')
  }
  await rm(worktree)
  assert.equal(existsSync(worktree.path), false)
  assert.equal(readFileSync(root + '/node_modules/dep/index.js', 'utf8'), 'dep\n')
})

test('where a copy is not free a link is made, and only those links are taken away before a deletion', async t => {
  const { place, root, create, rm, page, repo } = await opened(t)
  place.write(root + '/lib/dep.js', 'dep\n'); symlinkSync(root + '/lib', root + '/linked')
  await page.ask('repo.update', { repo: repo.id, updates: { symlinkPaths: ['linked'] } })
  const { worktree } = await create('one')
  assert.equal(readlinkSync(worktree.path + '/linked'), root + '/linked')
  // Git sees the link as a new file; the workspace is clean all the same, and one with real changes is not.
  writeFileSync(worktree.path + '/mine.txt', 'x')
  await assert.rejects(rm(worktree), { code: 'worktree_dirty' })
  assert.equal(readlinkSync(worktree.path + '/linked'), root + '/linked')
  rmSync(worktree.path + '/mine.txt')
  assert.equal((await rm(worktree)).removed, true)
  assert.equal(readFileSync(root + '/lib/dep.js', 'utf8'), 'dep\n')
})

test('a path that a branch leads out of the workspace is not followed, nor a link somebody else made removed', async t => {
  const place = scratch(t), project = path.join(place.dir, 'p'), workspace = path.join(place.dir, 'w'), outside = path.join(place.dir, 'out')
  place.write(project + '/a/b/file', 'x'); mkdirSync(workspace); mkdirSync(outside); symlinkSync(outside, workspace + '/a')
  const { links, problems } = await shareInto(project, workspace, ['a/b'], { cloning: async () => false })
  assert.deepEqual(links, [])
  assert.equal(problems.length, 1)
  assert.equal(existsSync(outside + '/b'), false)
  symlinkSync(outside, workspace + '/x')
  await unshare(workspace, [{ path: 'x', to: project + '/x' }, { path: '../out', to: 'y' }])
  assert.equal(lstatSync(workspace + '/x').isSymbolicLink(), true)
})

test('the branch of a new workspace gets the prefix that is set; a name written out does not', async t => {
  const settings = { branchPrefix: 'custom', branchPrefixCustom: ' /team/ada/ ' }
  const { create, page, place, root } = await opened(t, { settings })
  const { worktree } = await create('login page')
  assert.equal(worktree.branch, 'refs/heads/team/ada/login-page')
  assert.equal(path.basename(worktree.path), 'login-page')
  assert.equal((await create('two', { branchNameOverride: 'mine/two' })).worktree.branch, 'refs/heads/mine/two')
  assert.equal((await create('team/ada/three')).worktree.branch, 'refs/heads/team/ada/three')
  settings.branchPrefixCustom = 'bad~name'
  await assert.rejects(create('four'), { code: 'invalid_branch_prefix' })
  settings.branchPrefix = 'git-username'
  assert.equal((await create('five')).worktree.branch, 'refs/heads/five')
  place.git(root, 'config', 'github.user', 'ada')
  assert.equal((await create('six')).worktree.branch, 'refs/heads/ada/six')
  settings.branchPrefix = 'none'
  assert.equal((await create('seven')).worktree.branch, 'refs/heads/seven')
  assert.equal((await page.ask('worktree.detectedList', { repo: (await page.ask('repo.list')).repos[0].id })).worktrees.length, 7)
})

test('a workspace that starts from a remote branch gets what is there now, or is told that it could not', async t => {
  const it = await opened(t), bare = withRemote(it), { place, root, create } = it
  const before = place.git(root, 'rev-parse', 'origin/main')
  const fresh = await create('fresh', { baseBranch: 'origin/main' })
  assert.equal(fresh.warning, undefined)
  assert.equal(existsSync(fresh.worktree.path + '/newer.txt'), true)
  assert.notEqual(place.git(root, 'rev-parse', 'origin/main'), before)
  // Nothing but that branch is touched, and a local starting point asks nobody.
  assert.equal(existsSync(root + '/.git/FETCH_HEAD'), false)
  renameSync(bare, bare + '-away')
  assert.equal((await create('local', { baseBranch: 'main' })).warning, undefined)
  const stale = await create('stale', { baseBranch: 'origin/main' })
  assert.match(stale.warning, /^origin\/main could not be fetched \(.+\)\. The workspace starts from the copy on this computer, [0-9a-f]{7,} of \d{4}-\d\d-\d\d/)
  assert.equal(existsSync(stale.worktree.path + '/newer.txt'), true)
})

test('a branch goes with its workspace once it is merged, also when it was squashed', async t => {
  const { place, root, create, rm, commit, has } = await opened(t)
  const merged = (await create('merged')).worktree, squashed = (await create('squashed')).worktree, open = (await create('open')).worktree
  const unused = (await create('unused')).worktree
  for (const [row, file] of [[merged, 'm.txt'], [squashed, 's1.txt'], [squashed, 's2.txt'], [open, 'o.txt']]) commit(row.path, file)
  place.git(root, 'merge', '-q', '--no-edit', 'merged')
  place.git(root, 'merge', '-q', '--squash', 'squashed'); place.git(root, 'commit', '-qm', 'squash')
  for (const row of [merged, squashed, unused]) {
    assert.deepEqual(await rm(row), { removed: true, branchDeleted: true, branchDeleteOutcome: 'deleted' })
  }
  assert.deepEqual(['merged', 'squashed', 'unused'].map(has), [false, false, false])
  const head = place.git(open.path, 'rev-parse', 'HEAD')
  assert.deepEqual(await rm(open), { removed: true, branchDeleted: false, branchDeleteOutcome: 'preserved', preservedBranch: { branchName: 'open', head } })
  assert.equal(has('open'), true)
})

test('pushed is not merged; merged on the remote is; the branch everything starts from always stays', async t => {
  const it = await opened(t); withRemote(it)
  const { place, root, create, rm, commit, has } = it, make = async name => (await create(name, { baseBranch: 'origin/main' })).worktree
  const pushed = await make('pushed'), landed = await make('landed')
  commit(pushed.path, 'p.txt'); place.git(pushed.path, 'push', '-q', '-u', 'origin', 'pushed')
  commit(landed.path, 'l.txt'); place.git(landed.path, 'push', '-q', 'origin', 'landed:main')
  assert.equal((await rm(pushed)).branchDeleteOutcome, 'preserved')
  assert.equal((await rm(landed)).branchDeleteOutcome, 'deleted')
  place.git(root, 'switch', '-q', '-c', 'elsewhere')
  const main = (await create('main', { branchNameOverride: 'main', branchIntent: 'open-existing' })).worktree
  const kept = await rm(main)
  assert.deepEqual([kept.branchDeleted, kept.preservedBranch], [false, undefined])
  assert.match(kept.warning, /"main" is one this project starts from/)
  assert.equal(has('main'), true)
})

test('a kept branch is deleted when asked for, but not when it has moved or is open somewhere', async t => {
  const { place, root, create, rm, commit, has, page } = await opened(t)
  const row = (await create('open')).worktree
  commit(row.path, 'o.txt')
  const { preservedBranch: { head } } = await rm(row)
  const drop = expectedHead => page.ask('worktree.forceDeleteBranch', { worktree: 'id:' + row.id, branchName: 'open', expectedHead })
  await assert.rejects(drop('0'.repeat(40)), { code: 'branch_moved' })
  place.git(root, 'switch', '-q', 'open')
  await assert.rejects(drop(head), { code: 'branch_checked_out' })
  place.git(root, 'switch', '-q', 'main')
  assert.deepEqual(await drop(head), { deleted: true })
  assert.equal(has('open'), false)
  await assert.rejects(drop(head), { code: 'branch_not_found' })
})

test('before a deletion: ignored files kept nowhere else, and commits that were never pushed', async t => {
  const it = await opened(t), { place, root, create, commit, page } = it
  place.write(root + '/.gitignore', '.env*\nnode_modules/\nsecret/\n'); place.git(root, 'add', '.'); place.git(root, 'commit', '-qm', 'ignore')
  place.write(root + '/.env', 'A=1\n')
  const one = (await create('one')).worktree, ask = () => page.ask('git.atRiskLocalFiles', { worktree: 'id:' + one.id })
  place.write(one.path + '/.env', 'A=1\n'); place.write(one.path + '/node_modules/x.js', 'x')
  assert.deepEqual(await ask(), { count: 0, samplePaths: [], paths: [], complete: true })
  place.write(one.path + '/.env', 'A=2\n'); place.write(one.path + '/secret/key', 'k')
  assert.deepEqual((await ask()).paths, ['.env', 'secret/'])
  // Without a remote there is nothing a commit could have been pushed to.
  commit(one.path, 'c.txt')
  assert.equal((await ask()).unpushed, undefined)
  withRemote(it)
  const id = place.git(one.path, 'rev-parse', '--short', 'HEAD')
  assert.deepEqual((await ask()).unpushed, { count: 1, branch: true, commits: [{ id, subject: 'c.txt' }] })
  place.git(one.path, 'push', '-q', 'origin', 'one')
  assert.equal((await ask()).unpushed, undefined)
})

test('before a deletion: the newest ten commits that were never pushed are named, and all are counted', async t => {
  const it = await opened(t), { create, commit, page } = it
  withRemote(it)
  const one = (await create('one', { baseBranch: 'origin/main' })).worktree
  for (let n = 1; n <= 12; n++) commit(one.path, `c${n}.txt`)
  const { unpushed } = await page.ask('git.atRiskLocalFiles', { worktree: 'id:' + one.id })
  assert.equal(unpushed.count, 12)
  assert.deepEqual(unpushed.commits.map(c => c.subject), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map(n => `c${n}.txt`))
})

test('before a deletion: the programs it would end are named, and where that cannot be told it is said', async t => {
  let answer = { names: [], complete: true }
  const asked = [], it = await opened(t, { programs: async id => { asked.push(id); return typeof answer === 'function' ? answer() : answer } })
  const one = (await it.create('one')).worktree, ask = async () => (await it.page.ask('git.atRiskLocalFiles', { worktree: 'id:' + one.id })).running
  assert.equal(await ask(), undefined)
  assert.deepEqual(asked, [one.id])
  answer = { names: ['claude', 'node'], complete: true }
  assert.deepEqual(await ask(), answer)
  answer = () => { throw new Error('the backend is away') }
  assert.deepEqual(await ask(), { names: [], complete: false })
})

test('a workspace about to start from a remote branch: what the local one has beyond it is said', async t => {
  const it = await opened(t), { place, root, repo, commit, create, page, set } = it
  withRemote(it)
  const ask = async startFrom => (await page.ask('repo.baseRefDefault', { repo: repo.id, startFrom })).unpushed
  assert.equal(await ask(''), undefined)
  commit(root, 'mine.txt'); commit(root, 'more.txt')
  const behind = { base: 'origin/main', branch: 'main', ref: 'refs/heads/main', count: 2 }
  assert.deepEqual(await ask(''), behind)
  assert.deepEqual(await ask('origin/main'), behind)
  // Only asked for by a page that is about to make one.
  assert.equal('unpushed' in await page.ask('repo.baseRefDefault', { repo: repo.id }), false)
  // From the local branch it has them, and there is nothing to say.
  assert.equal(await ask(behind.ref), undefined)
  assert.equal(existsSync((await create('with', { baseBranch: behind.ref })).worktree.path + '/more.txt'), true)
  assert.equal(existsSync((await create('without', { baseBranch: behind.base })).worktree.path + '/more.txt'), false)
  await set({ worktreeBaseRef: 'main' })
  assert.equal(await ask(''), undefined)
  assert.equal(await ask('none-such'), undefined)
  place.git(root, 'push', '-q', '--force', 'origin', 'main')
  assert.equal(await ask('origin/main'), undefined)
})

/** Stands in for the tab book: remembers what it was asked to open. */
function book() {
  const opened = []
  return { opened, open: async (params, extra) => { opened.push({ ...params, ...extra }); return { tab: { parentTabId: 'tab-' + opened.length } } } }
}
const sha = text => createHash('sha256').update(text).digest('hex')
/** Runs what the setup tab would run, with a shell that ends at once in place of the one it leaves open. */
function runTab({ run: { argv, env } }, cwd) {
  const done = spawnSync('/bin/sh', argv.slice(1).map(arg => arg === '-ilc' ? '-c' : arg), { cwd, env: { PATH: process.env.PATH, ...env, MURCOTT_SETUP_SHELL: '/usr/bin/true' }, encoding: 'utf8' })
  return done.stdout + done.stderr
}

test('the person\'s own setup script runs in its own tab next to the first terminal', async t => {
  const { place, root, page, create, set } = await opened(t), tabs = book()
  await set({ hookSettings: { mode: 'auto', scripts: { setup: 'echo "$MURCOTT_WORKSPACE_NAME" > marker.txt', archive: '' } } })
  // Without terminals the workspace is made all the same, and it says what did not happen.
  const none = await create('none')
  assert.equal(none.setupReceipt.state, 'spawn_failed')
  assert.match(none.warning, /Setup could not be started: this host has no terminals/)
  page.service.useTerminals(tabs.open)
  const { worktree, setupReceipt, warning } = await create('one')
  assert.equal(warning, undefined)
  assert.deepEqual(setupReceipt, { requested: 'inherit', hookFound: true, startupPolicy: 'start-immediately', state: 'running' })
  assert.deepEqual(tabs.opened.map(tab => [tab.worktree, tab.title, tab.select]), [['id:' + worktree.id, undefined, undefined], ['id:' + worktree.id, 'Setup', false]])
  assert.match(runTab(tabs.opened[1], worktree.path), /Murcott: setup is done/)
  assert.equal(readFileSync(worktree.path + '/marker.txt', 'utf8'), 'one\n')
  assert.equal(place.git(worktree.path, 'status', '--porcelain'), '?? marker.txt')
  tabs.opened.length = 0
  assert.equal((await create('two', { setupDecision: 'skip' })).setupReceipt.state, 'skipped')
  assert.equal(tabs.opened.length, 1)
  await set({ hookSettings: { mode: 'auto', setupRunPolicy: 'ask', scripts: { setup: 'false', archive: '' } } })
  await assert.rejects(create('three'), { code: 'setup_decision_required' })
  assert.equal(existsSync(path.dirname(worktree.path) + '/three'), false)
  const asked = await create('three', { setupDecision: 'run' })
  assert.match(runTab(tabs.opened.at(-1), asked.worktree.path), /setup stopped with exit code 1/)
})

test('a script that comes with the repository runs only once exactly it was approved', async t => {
  const { place, root, page, repo, create, commit } = await opened(t), tabs = book()
  page.service.useTerminals(tabs.open)
  const text = 'echo first > marker.txt'
  commit(root, 'murcott.yaml', `scripts:\n  setup: ${text}\n`)
  const check = await page.ask('repo.hooksCheck', { repo: repo.id })
  assert.deepEqual([check.status, check.hasHooks, check.hooks.scripts.setup], ['ok', true, text])
  const first = await create('one')
  assert.deepEqual(first.setupTrustMismatch, { contentHash: sha(text), scriptContent: text })
  assert.deepEqual([first.setupReceipt.state, first.setupReceipt.unapprovedSharedSetupSkipped], ['skipped', true])
  assert.equal(tabs.opened.length, 1)
  const at = 'id:' + first.worktree.id, run = approvedSetupHash => page.ask('worktree.runApprovedSetup', { worktree: at, approvedSetupHash })
  assert.equal((await run(sha('other'))).status, 'mismatch')
  assert.equal(tabs.opened.length, 1)
  assert.deepEqual(await run(sha(text)), { status: 'started' })
  assert.equal(tabs.opened[1].title, 'Setup')
  assert.equal((await create('two', { approvedSetupHashes: ['x', sha(text)] })).setupReceipt.state, 'running')
  // Another branch may ask for something else: what that branch has is what is shown and compared.
  place.git(root, 'switch', '-q', '-c', 'other'); commit(root, 'murcott.yaml', 'scripts:\n  setup: rm -rf everything\n'); place.git(root, 'switch', '-q', 'main')
  const there = await page.ask('repo.hooksCheck', { repo: repo.id, createSource: { kind: 'base', baseBranch: 'other' } })
  assert.equal(there.hooks.scripts.setup, 'rm -rf everything')
  const third = await create('three', { baseBranch: 'other', approvedSetupHash: sha(text) })
  assert.equal(third.setupTrustMismatch.scriptContent, 'rm -rf everything')
})

test('an agent starts with its workspace from the fields that were picked, never from a command line', async t => {
  const { page, create, rm } = await opened(t), tabs = book()
  page.service.useTerminals(tabs.open)
  const made = await create('one', { startupAgent: 'claude', startupPrompt: 'hi', startupSessionOptions: { model: 'claude-haiku-5-5', effort: 'low' }, activate: true })
  assert.deepEqual(made.startupTerminal, { spawned: true, tabId: 'tab-1', surface: 'visible' })
  assert.deepEqual(tabs.opened, [{ worktree: 'id:' + made.worktree.id, agent: 'claude', agentPrompt: 'hi',
    start: { launch: { model: 'claude-haiku-5-5', options: { effort: 'low' } } } }])
  for (const more of [{ startupCommand: 'claude --x' }, { startupEnv: { A: '1' } }, { startupAgent: 'claude', startupAgentArgs: '--danger' },
    { startupAgent: 'claude', startupSessionOptions: { effort: 'low; rm' } }, { startupAgent: 'claude', startupSessionOptions: { verbose: true } },
    { startupAgent: 'claude', startupLaunchPreferences: { mode: 'whatever' } }, { startupAgent: 'claude', startupSessionOptions: { model: '--mcp-config' } }]) {
    await assert.rejects(create('two', more), error => ['unsupported', 'invalid_argument'].includes(error.code), JSON.stringify(more))
  }
  assert.equal(existsSync(path.dirname(made.worktree.path) + '/two'), false)
  page.service.useTerminals(async () => { throw Error('Agent claude is not installed on this host.') })
  const failed = await create('two', { startupAgent: 'claude' })
  assert.deepEqual(failed.startupTerminal, { spawned: false })
  assert.match(failed.warning, /The agent could not be started: Agent claude is not installed/)
})

test('the CLI a workspace starts with gets the launch settings, and what the dialog picked wins', async t => {
  const settings = openSettings({ path: ':memory:' }); t.after(() => settings.close())
  const { page, create } = await opened(t, { launchDefaults: settings.launchDefaults }), tabs = book()
  page.service.useTerminals(tabs.open)
  const start = async (name, more) => { await create(name, { startupAgent: 'claude', ...more }); return tabs.opened.at(-1).start }
  assert.deepEqual(await start('bare'), { env: {}, args: [], launch: { options: {} } })
  settings.mutateAgentLaunch({ type: 'permission', choice: 'accept-edits' })
  settings.mutateAgentLaunch({ type: 'launch-choices', agent: 'claude', patch: { model: 'claude-haiku-5-5', options: { effort: 'low' } } })
  settings.mutateAgentLaunch({ type: 'launch-choices', agent: 'claude', userArgs: '--add-dir "/a b" --verbose' })
  settings.mutateAgentLaunch({ type: 'environment-set', agent: 'claude', name: 'MY_VAR', value: 'here' })
  const set = { env: { MY_VAR: 'here' }, args: ['--add-dir', '/a b', '--verbose'], launch: { model: 'claude-haiku-5-5', options: { effort: 'low' } }, permissionMode: 'accept-edits' }
  assert.deepEqual(await start('as-set'), set)
  // The same as a tab opened from the tab bar.
  assert.deepEqual(settings.launchDefaults('claude'), set)
  assert.deepEqual(await start('mode', { startupLaunchPreferences: { mode: 'ask' } }), { ...set, permissionMode: 'ask' })
  assert.deepEqual(await start('model', { startupSessionOptions: { model: 'claude-opus-5-6' } }), { ...set, launch: { ...set.launch, model: 'claude-opus-5-6' } })
  const { permissionMode, ...own } = set
  assert.deepEqual(await start('own', { startupLaunchPreferences: { mode: 'own' } }), own)
})

test('an argument in Settings does not undo what the dialog picked', () => {
  const defaults = () => ({ env: {}, args: ['--permission-mode', 'plan', '--dangerously-skip-permissions', '--model=x', '--verbose'] })
  const args = more => agentWish({ startupAgent: 'claude', ...more }, defaults).start.args
  assert.equal(args().length, 5)
  assert.deepEqual(args({ startupLaunchPreferences: { mode: 'ask' } }), ['--model=x', '--verbose'])
  assert.deepEqual(args({ startupSessionOptions: { model: 'y' } }), ['--permission-mode', 'plan', '--dangerously-skip-permissions', '--verbose'])
})

// A CLI needs the real terminal backend, so the host's own wiring is read here, not run.
test('the host hands the launch settings to new workspaces as it does to new tabs', () => {
  const wiring = readFileSync(new URL('../core/rpc/assemble.mjs', import.meta.url), 'utf8')
  assert.match(wiring, /registerRepoRpc\(host, \{[^\n]*launchDefaults: settings\.launchDefaults\b/)
  assert.match(wiring, /openTabBook\(\{[^\n]*launchDefaults: settings\?\.launchDefaults\b/)
})

test('the archive script runs before a deletion, and the workspace stays when it fails', async t => {
  const { place, create, rm, set } = await opened(t), kept = path.join(place.dir, 'kept.txt')
  const script = archive => set({ hookSettings: { mode: 'auto', scripts: { setup: '', archive } } })
  await script(`echo "$MURCOTT_WORKSPACE_NAME" >> "${kept}"`)
  const one = (await create('one')).worktree
  place.write(one.path + '/new.txt', 'x')
  await assert.rejects(rm(one, { runHooks: true }), { code: 'worktree_dirty' })
  assert.equal(existsSync(kept), false)
  assert.equal((await rm(one, { runHooks: true, force: true })).archiveHookRan, true)
  assert.equal(readFileSync(kept, 'utf8'), 'one\n')
  await script('echo broken; exit 3')
  const two = (await create('two')).worktree
  await assert.rejects(rm(two, { runHooks: true }), error => error.code === 'worktree_archive_hook_failed' && /exited 3.*broken/.test(error.message))
  assert.equal(existsSync(two.path), true)
  const forced = await rm(two, { runHooks: true, allowFailedArchiveHook: true })
  assert.deepEqual([forced.removed, forced.archiveHookOverride.exitCode], [true, 3])
})

test('a new project is made with a first commit; what is in the way is named and left alone', async t => {
  const { place, page } = await opened(t), parentPath = path.join(place.dir, 'new')
  const make = (name, more) => page.ask('repo.create', { parentPath, name, kind: 'git', ...more })
  const as = config => { place.write(place.dir + '/config', config); return projects(t, { ...place, env: { ...place.env, GIT_CONFIG_GLOBAL: place.dir + '/config' } }) }
  const nobody = await as('[user]\n useConfigOnly = true\n').ask('repo.create', { parentPath, name: 'one', kind: 'git' })
  assert.equal(nobody.errorCode, 'gitIdentityMissing')
  assert.equal(existsSync(parentPath + '/one'), false)
  assert.equal((await make('plain', { kind: 'folder' })).repo.kind, 'folder')
  assert.equal((await make(' ')).errorCode, 'nameEmpty')
  assert.equal((await make('a/b')).errorCode, 'nameInvalid')
  assert.equal((await make('x', { parentPath: 'here' })).errorCode, 'parentNotAbsolute')
  place.write(parentPath + '/full/file.txt', 'mine')
  assert.equal((await make('full')).errorCode, 'targetNotEmpty')
  assert.equal(readFileSync(parentPath + '/full/file.txt', 'utf8'), 'mine')
  const named = as('[user]\n name = T\n email = t@example.invalid\n')
  const { repo } = await named.ask('repo.create', { parentPath, name: 'one', kind: 'git' })
  assert.deepEqual([repo.path, repo.kind], [parentPath + '/one', 'git'])
  assert.equal(place.git(repo.path, 'log', '--format=%s'), 'Initial commit')
  assert.ok((await named.ask('worktree.create', { repo: repo.id, name: 'w' })).worktree.path)
  assert.deepEqual(await page.ask('repo.gitAvailable'), { available: true })
})

test('a clone appears whole or not at all, and never runs a helper from its address', async t => {
  const it = await opened(t), { place, page } = it, bare = withRemote(it), destination = path.join(place.dir, 'clones')
  const clone = more => page.ask('repo.clone', { url: bare, destination, ...more })
  assert.deepEqual((await page.ask('repo.checkCloneTarget', { url: bare, destination })).target, { status: 'free', folderName: 'origin' })
  const { repo } = await clone()
  assert.equal(repo.path, destination + '/origin')
  assert.equal(existsSync(repo.path + '/newer.txt'), true)
  await assert.rejects(clone(), { code: 'target_not_empty' })
  assert.deepEqual((await page.ask('repo.checkCloneTarget', { url: bare, destination })).target,
    { status: 'taken', folderName: 'origin', reason: 'not-empty', suggestedFolderName: 'origin-2' })
  await assert.rejects(clone({ url: bare + '-none', folderName: 'x' }), { code: 'clone_failed' })
  for (const url of ['ext::sh -c touch% /tmp/x', '--upload-pack=touch x', '']) await assert.rejects(clone({ url }), { code: 'invalid_argument' })
  await assert.rejects(clone({ folderName: '../out' }), { code: 'invalid_argument' })
  assert.deepEqual(readdirSync(destination), ['origin'])
})

test('what the page may give up on is answered as a subscription too', async t => {
  const { page, repo, commit, root } = await opened(t)
  commit(root, 'murcott.yaml', 'scripts:\n  setup: echo hi\n')
  const [answer] = await page.stream('repo.hooksCheck', { repo: repo.id })
  assert.equal(answer.result.hooks.scripts.setup, 'echo hi')
  for (const [name, params] of [['repo.gitAvailable'], ['repo.defaultCreateParent'], ['repo.baseRefDefault', { repo: repo.id }], ['worktree.detectedList', { repo: repo.id }]]) {
    assert.equal((await page.stream(name, params))[0].ok, true, name)
  }
})
