// A project that is a plain folder, and the repositories that lie inside one.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

function workshop(t, options) {
  const place = scratch(t), root = path.join(place.dir, 'work')
  place.write(path.join(root, 'notes/plan.md'), 'plan needle\n')
  return { place, root, ...projects(t, place, options) }
}
const here = { expectedExecutionHostId: 'local' }

test('a folder without git becomes a project whose one workspace is the folder itself', async t => {
  const { ask, raw, root, announced, place } = workshop(t, { ids: () => 'id-1', clock: () => 5 })
  assert.equal((await raw('repo.add', { path: root })).error.code, 'not_a_git_repository')
  const { repo } = await ask('repo.add', { path: root + '/', kind: 'folder' })
  assert.deepEqual(repo, { id: 'id-1', path: root, displayName: 'work', badgeColor: '#737373', addedAt: 5,
    kind: 'folder', externalWorktreeVisibilityLegacy: false })
  symlinkSync(root, path.join(place.dir, 'link'))
  assert.deepEqual((await ask('repo.add', { path: path.join(place.dir, 'link'), kind: 'folder' })).repo, repo)
  assert.deepEqual(announced, [{ type: 'reposChanged' }])

  const found = await ask('worktree.detectedList', { repo: 'id-1' })
  assert.deepEqual([found.repoKind, found.authoritative, found.worktrees.length], ['folder', true, 1])
  const [row] = found.worktrees
  assert.deepEqual([row.id, row.path, row.branch, row.head, row.isMainWorktree, row.isBare, row.visible, row.displayName],
    ['id-1::' + root, root, '', '', true, false, true, 'work'])
  assert.equal((await ask('worktree.list', { repo: 'id-1' })).totalCount, 1)
  assert.equal((await ask('worktree.show', { worktree: 'id:' + row.id })).worktree.path, root)
  assert.equal((await ask('worktree.set', { worktree: 'id:' + row.id, comment: 'mine' })).worktree.comment, 'mine')
  await assert.rejects(ask('repo.add', { path: path.join(root, 'missing'), kind: 'folder' }), { code: 'folder_not_found' })
  await assert.rejects(ask('repo.add', { path: path.join(root, 'notes/plan.md'), kind: 'folder' }), { code: 'folder_not_found' })
})

test('its files are read, saved, listed and searched, and git is told apart from it', async t => {
  const { ask, raw, root } = workshop(t), { repo } = await ask('repo.add', { path: root, kind: 'folder' })
  const worktree = `id:${repo.id}::${root}`
  assert.deepEqual((await ask('files.readDir', { worktree, relativePath: '' })).map(row => row.name), ['notes'])
  await ask('files.write', { ...here, worktree, relativePath: 'notes/plan.md', content: 'new needle\n' })
  assert.equal(readFileSync(path.join(root, 'notes/plan.md'), 'utf8'), 'new needle\n')
  assert.deepEqual((await ask('files.searchPaths', { worktree, query: 'plan' })).files.map(row => row.relativePath), ['notes/plan.md'])
  assert.equal((await ask('files.search', { worktree, query: 'needle' })).totalMatches, 1)
  assert.match((await ask('git.status', { worktree })).readError, /not a git repository/)
  assert.equal((await raw('git.stage', { worktree, filePath: 'notes/plan.md' })).error.code, 'not_a_git_repository')
  // What only git can answer has nothing to say, and what only git can do is refused.
  assert.deepEqual(await ask('repo.baseRefDefault', { repo: repo.id }), { defaultBaseRef: null, remoteCount: 0 })
  assert.deepEqual((await ask('repo.searchRefs', { repo: repo.id, query: '' })).refs, [])
  assert.equal((await ask('hostedReview.getCreationEligibility', { repo: repo.id })).canCreate, false)
  for (const [method, params] of [['worktree.create', { repo: repo.id, name: 'x' }], ['worktree.rm', { worktree }]]) {
    const { error } = await raw(method, params)
    assert.equal(error.code, 'folder_project', method)
    assert.match(error.message, /plain folder/)
  }
  assert.equal(existsSync(path.join(root, 'notes/plan.md')), true)
})

test('a folder that is away keeps its row, and the kind cannot be changed by an update', async t => {
  const { ask, root } = workshop(t), { repo } = await ask('repo.add', { path: root, kind: 'folder' })
  await assert.rejects(ask('repo.update', { repo: repo.id, updates: { kind: 'git' } }), { code: 'unsupported' })
  assert.equal((await ask('repo.update', { repo: repo.id, updates: { kind: 'folder', displayName: 'W' } })).repo.kind, 'folder')
  renameSync(root, root + '-away')
  const found = await ask('worktree.detectedList', { repo: repo.id })
  assert.deepEqual([found.authoritative, found.worktrees], [false, []])
  assert.match(found.unavailableReason, /is not there/)
})

test('a folder that has become a repository can be added again as one, and keeps its record', async t => {
  const { ask, root, place } = workshop(t), { repo } = await ask('repo.add', { path: root, kind: 'folder' })
  place.repository('work')
  const again = (await ask('repo.add', { path: root })).repo
  assert.deepEqual([again.id, again.kind], [repo.id, 'git'])
  // A repository opened "as a folder" is the project it is.
  assert.equal((await ask('repo.add', { path: root, kind: 'folder' })).repo.kind, 'git')
  assert.equal((await ask('repo.list')).repos.length, 1)
})

test('repositories inside a folder are found, near ones first, and not looked for inside each other', async t => {
  const { ask, root, place } = workshop(t)
  for (const name of ['work/shop', 'work/apps/web', 'work/shop/vendored', 'work/node_modules/dep', 'work/apps/.hidden/x']) place.repository(name)
  mkdirSync(path.join(root, 'a/b/c/d'), { recursive: true })
  place.repository('work/a/b/c/d/too-deep')
  symlinkSync(place.repository('elsewhere'), path.join(root, 'link'))
  const scan = await ask('projectGroup.scanNested', { path: root })
  assert.equal(scan.selectedPathKind, 'non_git_folder')
  assert.deepEqual(scan.repos, [{ path: path.join(root, 'shop'), displayName: 'shop', depth: 1 },
    { path: path.join(root, 'apps/web'), displayName: 'web', depth: 2 }])
  assert.deepEqual([scan.truncated, scan.timedOut, scan.stopped, scan.maxDepth], [false, false, false, 3])
  assert.deepEqual((await ask('projectGroup.scanNested', { path: path.join(root, 'shop') })).repos, [])
})

test('the ones picked become projects of their own; the folder may be one beside them', async t => {
  const { ask, raw, root, place, announced } = workshop(t)
  for (const name of ['work/shop', 'work/apps/web']) place.repository(name)
  const outside = place.repository('elsewhere')
  const known = (await ask('repo.add', { path: path.join(root, 'shop') })).repo
  const folder = (await ask('repo.add', { path: root, kind: 'folder' })).repo
  const before = announced.length
  const ask3 = { parentPath: root, groupName: 'work', mode: 'separate',
    projectPaths: [path.join(root, 'shop'), path.join(root, 'apps/web'), outside, path.join(root, 'notes')] }
  const result = await ask('projectGroup.importNested', ask3)
  assert.deepEqual(result.projects.map(row => [row.status, row.errorCode ?? null]),
    [['already-known', null], ['imported', null], ['failed', 'not_in_scan'], ['failed', 'not_git_repository']])
  assert.deepEqual([result.importedCount, result.alreadyKnownCount, result.failedCount], [1, 1, 2])
  assert.equal(result.projects[0].projectId, known.id)
  const { repos } = await ask('repo.list')
  assert.deepEqual(repos.map(repo => [repo.displayName, repo.kind]), [['shop', 'git'], ['work', 'folder'], ['web', 'git']])
  assert.equal(repos[1].id, folder.id)
  assert.equal(announced.length, before + 1)
  for (const mode of ['project', 'group']) {
    assert.equal((await raw('projectGroup.importNested', { ...ask3, mode })).error.code, 'unsupported')
  }
  assert.deepEqual(readdirSync(root).sort(), ['apps', 'notes', 'shop'])
})
