import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { gitEnvironment, createGit } from '../core/repo/git.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

test('local picker checks the actual directory, repository and linked worktree without adding anything', async t => {
  const place = scratch(t), source = place.repository('shop')
  const { ask } = projects(t, place)
  const other = path.join(place.home, '工作 副本')
  place.git(source, 'worktree', 'add', '-q', '-b', 'check-folder', other)
  symlinkSync(place.home, path.join(place.home, 'again'))
  mkdirSync(path.join(place.home, 'plain'))
  mkdirSync(path.join(place.home, 'broken', '.git'), { recursive: true })
  const kind = async path => (await ask('files.browseServerDir', { path, checkProject: true })).projectKind
  assert.equal(await kind('~/again'), 'home')
  assert.equal(await kind(source), 'git')
  assert.equal(await kind('~/工作 副本'), 'git')
  assert.equal(await kind('~/broken'), 'unconfirmed')
  assert.equal(await kind('~/plain'), 'folder')
  assert.equal((await ask('files.browseServerDir', { path: source })).projectKind, undefined)
  assert.deepEqual((await ask('repo.list')).repos, [])
})

test('adding a repository answers the row the page keeps, stores its top folder, and announces it once', async t => {
  const place = scratch(t), root = place.repository('shop')
  mkdirSync(path.join(root, 'src'))
  const { ask, announced } = projects(t, place, { ids: () => 'id-1', clock: () => 5 })
  const { repo } = await ask('repo.add', { path: path.join(root, 'src') })
  assert.deepEqual(repo, { id: 'id-1', path: root, displayName: 'shop', badgeColor: '#737373', addedAt: 5,
    kind: 'git', externalWorktreeVisibilityLegacy: false })
  assert.deepEqual(announced, [{ type: 'reposChanged' }])
  assert.deepEqual(await ask('repo.list'), { repos: [repo], repoIconIds: {} })
})

test('adding the same project again, by link or through one of its worktrees, answers the same record', async t => {
  const place = scratch(t), root = place.repository('shop')
  place.git(root, 'worktree', 'add', '-q', '-b', 'side', path.join(place.dir, 'side'))
  symlinkSync(root, path.join(place.dir, 'link'))
  const { ask, announced } = projects(t, place)
  const { repo } = await ask('repo.add', { path: root })
  for (const again of [root, root + '/', path.join(place.dir, 'link'), path.join(place.dir, 'side')]) {
    assert.deepEqual((await ask('repo.add', { path: again })).repo, repo)
  }
  assert.equal((await ask('repo.list')).repos.length, 1)
  assert.equal(announced.length, 1)
})

test('what cannot be added says why in words the page can show', async t => {
  const place = scratch(t), { ask, raw, announced } = projects(t, place)
  const plain = path.join(place.dir, 'plain')
  mkdirSync(plain)
  for (const wrong of [plain, path.join(place.dir, 'missing')]) {
    const answer = await raw('repo.add', { path: wrong })
    assert.deepEqual(answer.error, { code: 'not_a_git_repository', message: 'Not a valid git repository: ' + wrong })
  }
  await assert.rejects(ask('repo.add', { path: 'relative' }), { code: 'invalid_argument' })
  await assert.rejects(ask('repo.update', { repo: 'nobody', updates: {} }), { code: 'repo_not_found' })
  assert.deepEqual(announced, [])
})

test('git that is missing or silent is reported as that, not as a bad folder', async t => {
  const place = scratch(t), root = place.repository('shop')
  const missing = projects(t, place, { git: createGit({ bin: path.join(place.dir, 'no-git'), env: place.env }) })
  await assert.rejects(missing.ask('repo.add', { path: root }), { code: 'git_unavailable' })
  const env = gitEnvironment({ PATH: '/bin', GIT_DIR: '/x', GIT_ASKPASS: 'x', SSH_ASKPASS: 'x', EDITOR: 'vi', GIT_CONFIG_GLOBAL: '/g' })
  assert.equal(env.GIT_DIR ?? env.GIT_ASKPASS ?? env.SSH_ASKPASS ?? env.EDITOR, undefined)
  assert.equal(env.GIT_CONFIG_GLOBAL, '/g')
  assert.equal(env.GIT_TERMINAL_PROMPT, '0')
})

test('ids, names, colours, order and settings survive reopening the file', async t => {
  const place = scratch(t), db = path.join(place.dir, 'repo.sqlite')
  const first = projects(t, place, { db })
  const a = (await first.ask('repo.add', { path: place.repository('a') })).repo
  const b = (await first.ask('repo.add', { path: place.repository('b') })).repo
  const updated = (await first.ask('repo.update', { repo: a.id,
    updates: { displayName: ' Alpha ', badgeColor: 'F00', worktreeBaseRef: 'refs/heads/main' } })).repo
  assert.deepEqual([updated.displayName, updated.badgeColor, updated.worktreeBaseRef], ['Alpha', '#ff0000', 'refs/heads/main'])
  assert.deepEqual(await first.ask('repo.reorder', { orderedIds: [b.id, a.id] }), { status: 'applied' })
  assert.deepEqual(await first.ask('repo.reorder', { orderedIds: [b.id] }), { status: 'rejected' })
  await first.ask('worktree.set', { worktree: `id:${a.id}::${a.path}`, comment: 'keep' })
  first.close()
  const second = projects(t, place, { db })
  assert.deepEqual((await second.ask('repo.list')).repos, [b, updated])
  assert.equal((await second.ask('worktree.detectedList', { repo: a.id })).worktrees[0].comment, 'keep')
  const cleared = (await second.ask('repo.update', { repo: a.id, updates: { worktreeBaseRef: null } })).repo
  assert.equal('worktreeBaseRef' in cleared, false)
})

test('removing a project forgets it and leaves the folder alone', async t => {
  const place = scratch(t), root = place.repository('shop'), { ask, announced } = projects(t, place)
  const { repo } = await ask('repo.add', { path: root })
  assert.deepEqual(await ask('repo.rm', { repo: repo.id }), { removed: true })
  assert.deepEqual((await ask('repo.list')).repos, [])
  assert.equal(place.git(root, 'status', '--porcelain'), '')
  assert.equal(announced.length, 2)
})

test('the folder picker lists home and ordinary folders, folders first, and marks repositories when asked', async t => {
  const place = scratch(t), { ask } = projects(t, place)
  place.write(path.join(place.home, 'file.txt'), '')
  for (const name of ['p10', 'p2', '.hidden']) mkdirSync(path.join(place.home, name))
  place.repository('home/repo')
  symlinkSync(path.join(place.home, 'p2'), path.join(place.home, 'z-link'))
  symlinkSync(path.join(place.home, 'nowhere'), path.join(place.home, 'broken'))
  const home = await ask('files.browseServerDir', { path: '~' })
  assert.equal(home.resolvedPath, place.home)
  assert.deepEqual(home.entries.map(entry => entry.name), ['.hidden', 'p2', 'p10', 'repo', 'z-link', 'broken', 'file.txt'])
  assert.deepEqual(home.entries[4], { name: 'z-link', isDirectory: true, isSymlink: true })
  assert.deepEqual(home.entries[5], { name: 'broken', isDirectory: false, isSymlink: true })
  assert.equal(home.entries.some(entry => 'isGitRepo' in entry), false)
  const marked = await ask('files.browseServerDir', { path: place.home, markGitRepos: true })
  assert.deepEqual(marked.entries.filter(entry => entry.isGitRepo).map(entry => entry.name), ['repo'])
  assert.equal((await ask('files.browseServerDir', { path: '~/repo' })).resolvedPath, path.join(place.home, 'repo'))
  await assert.rejects(ask('files.browseServerDir', { path: '~/none' }), /does not exist/)
  await assert.rejects(ask('files.browseServerDir', { path: '~/file.txt' }), /is not a folder/)
})

test('the scan before adding says whether the folder is a repository, and which ones are in it', async t => {
  const place = scratch(t), root = place.repository('outer/shop'), { ask } = projects(t, place)
  const yes = await ask('projectGroup.scanNested', { path: root })
  assert.deepEqual([yes.selectedPath, yes.selectedPathKind, yes.repos, yes.timedOut], [root, 'git_repo', [], false])
  const no = await ask('projectGroup.scanNested', { path: path.join(place.dir, 'outer') })
  assert.deepEqual([no.selectedPathKind, no.repos], ['non_git_folder', [{ path: root, displayName: 'shop', depth: 1 }]])
  assert.equal(realpathSync(root), root)
})

test('branches to start from: the default one, and a search over local refs only', async t => {
  const place = scratch(t), root = place.repository('shop'), { ask } = projects(t, place)
  const repo = (await ask('repo.add', { path: root })).repo.id
  assert.deepEqual(await ask('repo.baseRefDefault', { repo }), { defaultBaseRef: 'main', remoteCount: 0 })
  place.git(root, 'branch', 'feature/login')
  place.git(root, 'remote', 'add', 'origin', path.join(place.dir, 'nowhere'))
  place.git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  place.git(root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  assert.deepEqual(await ask('repo.baseRefDefault', { repo }), { defaultBaseRef: 'origin/main', remoteCount: 1 })
  const found = await ask('repo.searchRefs', { repo, query: 'LOGIN' })
  assert.deepEqual(found, { refs: ['refs/heads/feature/login'],
    refDetails: [{ refName: 'refs/heads/feature/login', localBranchName: 'feature/login' }], truncated: false })
  const every = await ask('repo.searchRefs', { repo, query: '', limit: 2 })
  assert.deepEqual([every.refs.length, every.truncated], [2, true])
  const remote = await ask('repo.searchRefs', { repo, query: '', namespace: 'remote' })
  assert.deepEqual(remote.refDetails, [{ refName: 'refs/remotes/origin/main', localBranchName: 'main' }])
})
