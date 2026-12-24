// The commit list, its pages and refs, and the branches the picker offers.
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t, options) {
  const place = scratch(t), root = place.repository('app', options), page = projects(t, place)
  const { repo } = await page.ask('repo.add', { path: root })
  const worktree = `id:${repo.id}::${root}`
  const commit = (name, message = name) => {
    place.write(path.join(root, name), name + '\n')
    place.git(root, 'add', '.')
    place.git(root, 'commit', '-qm', message)
    return place.git(root, 'rev-parse', 'HEAD')
  }
  return { place, root, page, commit, git: (...args) => place.git(root, ...args), ask: (method, more) => page.ask(method, { worktree, ...more }) }
}
const subjects = page => page.items.map(item => item.subject)

test('history lists commits newest first with parents, whole message and refs, page by page', async t => {
  const { git, commit, ask } = await opened(t), first = git('rev-parse', 'HEAD')
  const second = commit('b', 'second, 二\n\n1 file changed in the body\n')
  git('tag', '-a', 'v1', '-m', 'v1')
  git('branch', 'with,comma')
  const page = await ask('git.history', { limit: 1 }), [item] = page.items
  assert.deepEqual([page.hasMore, page.limit, page.items.length], [true, 1, 1])
  assert.deepEqual([item.id, item.parentIds, item.subject, item.message], [second, [first], 'second, 二', 'second, 二\n\n1 file changed in the body'])
  assert.deepEqual([item.author, item.authorEmail, item.displayId, item.timestamp],
    ['Test', 'test@example.invalid', second.slice(0, 7), Number(git('show', '-s', '--format=%at', 'HEAD')) * 1000])
  assert.deepEqual(item.references.map(ref => [ref.id, ref.name, ref.category]), [['refs/heads/main', 'main', 'branches'],
    ['refs/heads/with,comma', 'with,comma', 'branches'], ['refs/tags/v1', 'v1', 'tags']])
  assert.deepEqual(page.currentRef, { id: 'refs/heads/main', name: 'main', revision: second, category: 'branches' })
  const rest = await ask('git.history', { limit: 1, skip: 1 })
  assert.deepEqual([subjects(rest), rest.hasMore, rest.skip], [['first'], false, 1])
})

test('only what a branch added, with counts and what was pushed', async t => {
  const { git, commit, ask } = await opened(t)
  git('switch', '-qc', 'work')
  const pushed = commit('b')
  git('update-ref', 'refs/remotes/origin/work', pushed)
  git('remote', 'add', 'origin', '/nowhere')
  commit('c')
  const page = await ask('git.history', { branchOnly: true, baseRef: 'main' })
  assert.deepEqual(page.items.map(item => [item.subject, item.pushed, item.statistics]),
    [['c', false, { files: 1, insertions: 1, deletions: 0 }], ['b', true, { files: 1, insertions: 1, deletions: 0 }]])
  assert.deepEqual([page.branch.ahead, page.branch.behind, page.branch.unpushed, page.branch.baseRef.id], [2, 0, 1, 'refs/heads/main'])
  const list = await ask('git.history', { branchOnly: true, branchListOnly: true, baseRef: 'main' })
  assert.deepEqual([subjects(list), Object.keys(list.branch)], [['c', 'b'], ['baseRef']])
  // The branch's own copy on the remote is no base to cut at.
  assert.deepEqual(subjects(await ask('git.history', { branchOnly: true, baseRef: 'origin/work' })), ['c', 'b', 'first'])
})

test('incoming and outgoing commits are told from the upstream', async t => {
  const { git, commit, ask } = await opened(t), first = git('rev-parse', 'HEAD')
  const there = commit('theirs')
  git('update-ref', 'refs/remotes/origin/main', there)
  git('reset', '-q', '--hard', first)
  commit('ours')
  git('remote', 'add', 'origin', '/nowhere')
  git('config', 'branch.main.remote', 'origin')
  git('config', 'branch.main.merge', 'refs/heads/main')
  const page = await ask('git.history')
  assert.deepEqual([page.mergeBase, page.hasIncomingChanges, page.hasOutgoingChanges, page.remoteRef.name], [first, true, true, 'origin/main'])
})

test('a page of chosen refs keeps its commits when a branch moves; an unknown token starts over', async t => {
  const { git, commit, ask } = await opened(t)
  git('switch', '-qc', 'side')
  commit('b')
  git('switch', '-q', 'main')
  const refs = ['refs/heads/side'], page = await ask('git.history', { refs, limit: 1 })
  assert.deepEqual([subjects(page), page.resolvedRefs], [['b'], refs])
  git('branch', '-f', 'side', 'main')
  const next = await ask('git.history', { refs, limit: 1, skip: 1, historyToken: page.historyToken })
  assert.deepEqual([subjects(next), next.historyToken], [['first'], page.historyToken])
  assert.equal((await ask('git.history', { refs: 'all', historyToken: page.historyToken })).historyChanged, true)
  assert.deepEqual(await ask('git.history', { refs, historyToken: 'gone' }).then(p => [p.historyChanged, p.items]), [true, []])
  for (const bad of [['main'], ['--all'], ['refs/heads/a b'], 'everything']) await assert.rejects(ask('git.history', { refs: bad }), { code: 'invalid_argument' })
})

test('a repository without commits has an empty history and no branches', async t => {
  const { ask } = await opened(t, { commit: false }), page = await ask('git.history', { refs: 'all' })
  assert.deepEqual([page.items, page.hasMore, page.currentRef], [[], false, undefined])
  assert.deepEqual(await ask('git.localBranches'), { current: null, branches: [], committedAt: {}, worktreePaths: {} })
})

test('local branches put the current one first and say which are open elsewhere; refs can be searched', async t => {
  const { place, root, git, commit, ask } = await opened(t), other = path.join(place.dir, 'other')
  git('branch', 'alpha')
  git('worktree', 'add', '-q', '-b', 'zeta', other)
  const at = Number(git('show', '-s', '--format=%ct', 'HEAD')) * 1000
  assert.deepEqual(await ask('git.localBranches'), { current: 'main', branches: ['main', 'alpha', 'zeta'],
    committedAt: { main: at, alpha: at, zeta: at }, worktreePaths: { main: root, zeta: other } })
  const found = await ask('git.refs', { query: 'ZET' })
  assert.deepEqual(found.map(ref => [ref.id, ref.category, ref.worktreePath]), [['refs/heads/zeta', 'branches', other]])
  git('switch', '-q', '--detach')
  assert.equal((await ask('git.localBranches')).current, null)
  assert.equal((await ask('git.history')).currentRef.category, 'commits')
  assert.equal(typeof commit('x'), 'string')
})

test('a merge that is under way is named', async t => {
  const { place, root, git, commit, ask } = await opened(t)
  assert.equal(await ask('git.conflictOperation'), 'unknown')
  git('switch', '-qc', 'side')
  commit('a.txt', 'side')
  git('switch', '-q', 'main')
  place.write(path.join(root, 'a.txt'), 'main\n')
  git('commit', '-qam', 'main')
  assert.throws(() => git('merge', 'side'))
  assert.equal(await ask('git.conflictOperation'), 'merge')
})
