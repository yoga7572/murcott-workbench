// Moving a worktree to another branch or commit, and making branches.
import assert from 'node:assert/strict'
import { chmodSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t) {
  const place = scratch(t), root = place.repository('shop'), page = projects(t, place)
  const { id } = (await page.ask('repo.add', { path: root })).repo, worktree = `id:${id}::${root}`
  const git = (...args) => place.git(root, ...args)
  return { page, place, root, id, git, put: (name, text = name) => place.write(path.join(root, name), text),
    read: name => readFileSync(path.join(root, name), 'utf8'), branch: () => git('branch', '--show-current'), head: () => git('rev-parse', 'HEAD'),
    go: (kind, name) => page.ask('git.switchBranch', { worktree, target: { kind, name } }),
    out: (branch, detached) => page.ask('git.checkout', { worktree, branch, detached }),
    make: (name, startPoint) => page.ask('git.createBranch', { worktree, name, startPoint }) }
}

test('a new branch and back; open changes come along, and the page hears of each move', async t => {
  const { branch, git, go, head, id, page, put, read } = await opened(t)
  put('note.txt'); page.announced.length = 0
  assert.deepEqual(await go('new', 'feat/one'), { ok: true, branch: 'feat/one', head: head() })
  assert.deepEqual([branch(), read('note.txt')], ['feat/one', 'note.txt'])
  assert.deepEqual(page.announced, [{ type: 'worktreesChanged', repoId: id }])
  assert.equal((await go('local', 'main')).branch, 'main')
  assert.equal(git('branch', '--format=%(refname:short)'), 'feat/one\nmain')
  const taken = await page.raw('git.switchBranch', { worktree: `id:${id}::${git('rev-parse', '--show-toplevel')}`, target: { kind: 'new', name: 'main' } })
  assert.deepEqual([taken.error.code, taken.error.data], ['branch_exists', { existingBranch: 'main' }])
})

test('changes a switch would lose: git refuses, in its own words, and nothing moves', async t => {
  const { branch, git, go, out, put, read } = await opened(t), first = git('rev-parse', 'HEAD')
  git('switch', '-qc', 'other'); put('a.txt', 'other\n'); git('commit', '-qam', 'other'); git('switch', '-q', 'main')
  put('a.txt', 'mine\n')
  await assert.rejects(go('local', 'other'), { code: 'git_refused',
    message: /^Your local changes to the following files would be overwritten by checkout:\na\.txt\nPlease commit your changes or stash them/ })
  await assert.rejects(out(git('rev-parse', 'other'), true), { message: /would be overwritten/ })
  assert.deepEqual([branch(), read('a.txt'), git('rev-parse', 'HEAD')], ['main', 'mine\n', first])
})

test('a branch of a remote gets a local one that follows it; the same one is not made twice', async t => {
  const { branch, git, go, place } = await opened(t), far = place.repository('far', { bare: true })
  git('remote', 'add', 'origin', far); git('push', '-q', 'origin', 'main:topic/x', 'main:main'); git('fetch', '-q')
  assert.equal((await go('remote', 'origin/topic/x')).branch, 'topic/x')
  assert.equal(git('rev-parse', '--abbrev-ref', '@{u}'), 'origin/topic/x')
  await assert.rejects(go('remote', 'origin/main'), { code: 'branch_exists' })
  git('switch', '-q', 'main')
  assert.equal((await go('remote', 'refs/remotes/origin/topic/x')).branch, 'topic/x')
  assert.equal(branch(), 'topic/x')
  await assert.rejects(go('remote', 'origin/none'), { code: 'branch_not_found' })
})

test('one commit without a branch, and commits made there are not left behind', async t => {
  const { branch, git, go, head, make, out, put } = await opened(t), first = head()
  put('a.txt', '2'); git('commit', '-qam', 'second'); const second = head()
  assert.deepEqual(await out(first, true), { ok: true, branch: first })
  assert.deepEqual([branch(), head()], ['', first])
  put('a.txt', 'loose'); git('commit', '-qam', 'loose'); const loose = head()
  await assert.rejects(go('local', 'main'), { code: 'loose_commits' })
  await assert.rejects(out(second, true), { code: 'loose_commits' })
  assert.equal(head(), loose)
  assert.deepEqual(await make('saved', loose), { outcome: 'landed', branch: 'saved', commitId: loose })
  assert.deepEqual(await out('main'), { ok: true, branch: 'main' })
  assert.equal(branch(), 'main')
})

test('a hook that fails after the move: moved, with what it said', async t => {
  const { branch, git, go, head, page, place, root } = await opened(t)
  git('branch', 'other')
  place.write(path.join(root, '.git/hooks/post-checkout'), '#!/bin/sh\necho "error: no database" >&2\nexit 1\n')
  chmodSync(path.join(root, '.git/hooks/post-checkout'), 0o755)
  const { warning, ...rest } = await go('local', 'other')
  assert.deepEqual([rest.branch, branch()], ['other', 'other'])
  assert.match(warning, /^Switched to other, but git reported a problem: no database/)
  const answer = await page.raw('git.checkout', { worktree: `path:${root}`, branch: head(), detached: true })
  assert.deepEqual([answer.ok, answer.error.data], [false, { outcome: 'landed-with-warning' }])
})

test('names and commits that are none are refused', async t => {
  const { branch, git, go, head, make, out } = await opened(t)
  for (const name of ['-f', '--orphan', 'a b', 'a..b', 'HEAD', 'x.lock', '', '@{-1}', 'a\0b']) {
    await assert.rejects(go('new', name), { code: 'invalid_argument' }, name)
    await assert.rejects(go('local', name), { code: 'invalid_argument' }, name)
    await assert.rejects(make(name, head()), { code: 'invalid_argument' }, name)
  }
  await assert.rejects(go('local', 'none'), { code: 'branch_not_found' })
  await assert.rejects(make('x', 'main'), { code: 'invalid_argument' })
  await assert.rejects(make('main', head()), { code: 'branch_exists' })
  await assert.rejects(out('main', true), { code: 'invalid_argument' })
  assert.deepEqual([branch(), git('branch', '--format=%(refname:short)')], ['main', 'main'])
})
