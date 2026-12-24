// One commit seen by itself, and which commit each line of a file comes from.
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t) {
  const place = scratch(t), root = place.repository('shop')
  place.env.GIT_CONFIG_GLOBAL = path.join(place.dir, 'settings')
  place.write(place.env.GIT_CONFIG_GLOBAL, '')
  const page = projects(t, place)
  const { id } = (await page.ask('repo.add', { path: root })).repo, worktree = `id:${id}::${root}`
  return { settings: place.env.GIT_CONFIG_GLOBAL, git: (...args) => place.git(root, ...args), put: (name, text) => place.write(path.join(root, name), text),
    ask: (method, more) => page.ask('git.' + method, { worktree, ...more }) }
}

test('what a commit changed, with both sides; the first commit against nothing', async t => {
  const { ask, git, put } = await opened(t), first = git('rev-parse', 'HEAD')
  put('b.txt', '1\n2\n3\n4\n5\n'); git('add', '.'); git('commit', '-qm', 'b')
  git('mv', 'b.txt', 'c.txt'); put('a.txt', 'one\n2\nthree\n'); git('commit', '-qam', 'both')
  const commitId = git('rev-parse', 'HEAD'), parent = git('rev-parse', 'HEAD^')
  const { summary, entries } = await ask('commitCompare', { commitId })
  assert.deepEqual(summary, { commitOid: commitId, parentOid: parent, compareRef: commitId.slice(0, 7), baseRef: parent.slice(0, 7), changedFiles: 2, status: 'ready' })
  assert.deepEqual(entries, [{ path: 'a.txt', status: 'modified', added: 2, removed: 1 }, { path: 'c.txt', status: 'renamed', oldPath: 'b.txt', added: 0, removed: 0 }])
  put('a.txt', 'not committed')
  const diff = await ask('commitDiff', { commitOid: commitId, parentOid: parent, filePath: 'a.txt' })
  assert.deepEqual([diff.kind, diff.originalContent, diff.modifiedContent], ['text', 'one\ntwo\n', 'one\n2\nthree\n'])
  const moved = await ask('commitDiff', { commitOid: commitId, parentOid: parent, filePath: 'c.txt', oldPath: 'b.txt' })
  assert.equal(moved.originalContent, moved.modifiedContent)

  const root = await ask('commitCompare', { commitId: first })
  assert.deepEqual([root.summary.parentOid, root.summary.baseRef, root.entries], [null, 'empty tree', [{ path: 'a.txt', status: 'added', added: 2, removed: 0 }]])
  assert.equal((await ask('commitDiff', { commitOid: first, parentOid: null, filePath: 'a.txt' })).originalContent, '')
  for (const bad of ['f'.repeat(40), '--all', 'main']) assert.equal((await ask('commitCompare', { commitId: bad })).summary.status, 'invalid-commit')
  await assert.rejects(ask('commitDiff', { commitOid: '--all', filePath: 'a.txt' }), { code: 'invalid_argument' })
})

test('who wrote each line, as committed; asked again it only says that nothing moved', async t => {
  const { ask, git, put, settings } = await opened(t), first = git('rev-parse', 'HEAD')
  put('a.txt', 'one\nTWO\n'); git('-c', 'user.name=Ann B', 'commit', '-qam', 'shout')
  const second = git('rev-parse', 'HEAD')
  put('a.txt', 'not committed\none\nTWO\n')
  const answer = await ask('blame', { filePath: 'a.txt' })
  assert.deepEqual([answer.kind, answer.headOid, answer.headText], ['ready', second, 'one\nTWO\n'])
  const by = line => answer.commits[answer.ranges[answer.ranges.findIndex((start, at) => at % 3 === 0 && start === line) + 2]]
  assert.deepEqual([by(1).oid, by(2).oid, by(2).author, by(2).summary, by(1).authorEmail], [first, second, 'Ann B', 'shout', 'test@example.invalid'])
  assert.ok(by(2).authorTime > 1e12)
  assert.deepEqual(await ask('blame', { filePath: 'a.txt', knownHeadOid: second }), { kind: 'unchanged' })
  put('new.txt', 'x')
  assert.deepEqual(await ask('blame', { filePath: 'new.txt' }), { kind: 'untracked' })
  git('config', '--file', settings, 'blame.ignoreRevsFile', '.not-there')
  assert.equal((await ask('blame', { filePath: 'a.txt' })).kind, 'ready')
})
