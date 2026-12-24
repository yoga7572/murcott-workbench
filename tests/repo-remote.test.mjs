// Fetching, pulling and pushing, against bare repositories on this machine only.
import assert from 'node:assert/strict'
import { chmodSync, readFileSync, renameSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { remoteReason } from '../core/repo/remote.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t) {
  const place = scratch(t), root = place.repository('shop'), far = place.repository('far', { bare: true }), page = projects(t, place)
  const git = (...args) => place.git(root, ...args)
  git('remote', 'add', 'origin', far)
  const { id } = (await page.ask('repo.add', { path: root })).repo, worktree = `id:${id}::${root}`
  // Someone else's clone, for commits that arrive on the remote.
  const elsewhere = () => {
    const other = path.join(place.dir, 'other')
    place.git(place.dir, 'clone', '-q', far, other)
    place.git(other, 'config', 'user.name', 'Other'); place.git(other, 'config', 'user.email', 'other@example.invalid')
    return (name, text) => { place.write(path.join(other, name), text); place.git(other, 'add', '.'); place.git(other, 'commit', '-qm', name); place.git(other, 'push', '-q') }
  }
  return { page, place, root, far, git, elsewhere, put: (name, text = name) => place.write(path.join(root, name), text),
    read: name => readFileSync(path.join(root, name), 'utf8'), there: ref => place.git(far, 'rev-parse', ref), head: () => git('rev-parse', 'HEAD'),
    ask: (method, more) => page.ask('git.' + method, { worktree, ...more }), upstream: () => page.ask('git.upstreamStatus', { worktree }) }
}

test('publish, commit and push: the remote has the commit and the branch follows it', async t => {
  const { ask, git, head, put, there, upstream } = await opened(t)
  assert.deepEqual(await ask('push', { publish: true }), { ok: true })
  assert.deepEqual([there('main'), git('rev-parse', '--abbrev-ref', '@{u}')], [head(), 'origin/main'])
  put('a.txt', 'more\n'); git('commit', '-qam', 'second')
  assert.equal((await upstream()).ahead, 1)
  await ask('push')
  assert.equal(there('main'), head())
  assert.deepEqual([(await upstream()).ahead, (await upstream()).behind], [0, 0])
})

test('fetch tells what is new and touches no file; pull brings it', async t => {
  const { ask, elsewhere, head, page, read, there, upstream } = await opened(t)
  await ask('push'); elsewhere()('b.txt', 'theirs\n')
  const before = head()
  assert.deepEqual(await ask('fetch'), { ok: true })
  assert.deepEqual([(await upstream()).behind, head()], [1, before])
  page.announced.length = 0
  assert.deepEqual(await ask('pull'), { ok: true, autostashConflict: false })
  assert.deepEqual([head(), read('b.txt')], [there('main'), 'theirs\n'])
  assert.equal(page.announced[0].type, 'worktreesChanged')
})

test('both sides have new commits: no merge is made and no push forced, and git says why', async t => {
  const { ask, elsewhere, git, head, put, there } = await opened(t)
  git('config', 'pull.rebase', 'true')
  await ask('push'); elsewhere()('b.txt', 'theirs\n'); put('c.txt'); git('add', '.'); git('commit', '-qm', 'mine')
  const [mine, theirs] = [head(), there('main')]
  await assert.rejects(ask('push'), { code: 'git_refused', message: /! \[rejected\].*fetch first/ })
  await assert.rejects(ask('pull'), { code: 'git_refused', message: /^fatal: Not possible to fast-forward, aborting\.\nBoth this branch and origin\/main have new commits/ })
  await assert.rejects(ask('fastForward'), { code: 'git_refused' })
  await assert.rejects(ask('push', { forceWithLease: true }), { message: /does not force/ })
  assert.deepEqual([head(), there('main'), git('status', '--porcelain')], [mine, theirs, ''])
})

test('open changes a pull would lose stay, with git\'s reason', async t => {
  const { ask, elsewhere, head, put, read } = await opened(t)
  await ask('push'); elsewhere()('a.txt', 'theirs\n'); put('a.txt', 'mine\n')
  const before = head()
  await assert.rejects(ask('pull'), { message: /^error: Your local changes to the following files would be overwritten by merge:\n\ta\.txt/ })
  assert.deepEqual([head(), read('a.txt')], [before, 'mine\n'])
})

test('a failed push says what the remote said, or that it is not there', async t => {
  const { ask, far, git, place } = await opened(t)
  const hook = path.join(far, 'hooks/pre-receive')
  place.write(hook, '#!/bin/sh\necho "main is frozen until Monday"\nexit 1\n'); chmodSync(hook, 0o755)
  await assert.rejects(ask('push'), { message: /remote: main is frozen until Monday\n.*\[remote rejected\]/ })
  assert.equal(place.git(far, 'for-each-ref'), '')
  renameSync(far, far + '-gone')
  for (const method of ['push', 'fetch']) await assert.rejects(ask(method), { message: /^fatal: '.*far' does not appear to be a git repository/ })
  git('remote', 'remove', 'origin')
  await assert.rejects(ask('push'), { message: /no remote to push to/ })
  await assert.rejects(ask('pull'), { message: 'Branch has no upstream. Publish the branch first.' })
})

test('a branch started from origin/main is not pushed onto main', async t => {
  const { ask, git, head, put, there } = await opened(t)
  await ask('push'); const main = there('main')
  git('switch', '-qc', 'feature', '--track', 'origin/main'); put('f.txt'); git('add', '.'); git('commit', '-qm', 'f')
  await ask('push')
  assert.deepEqual([there('main'), there('feature'), git('rev-parse', '--abbrev-ref', '@{u}')], [main, head(), 'origin/feature'])
  git('push', '-q', 'origin', 'feature:shared'); git('fetch', '-q')
  git('switch', '-qc', 'mine', '--track', 'origin/shared')
  await assert.rejects(ask('push'), { message: /Refusing to push 'mine' to 'origin\/shared'/ })
})

test('the page names a remote that is set up, never an address or an option', async t => {
  const { ask, far, place } = await opened(t)
  for (const target of [{ remoteName: far, branchName: 'main' }, { remoteName: '--upload-pack=x', branchName: 'main' }, { remoteName: 'origin', branchName: '-x' },
    { remoteName: 'origin', branchName: 'a:b' }]) {
    for (const method of ['push', 'fetch', 'pull']) await assert.rejects(ask(method, { pushTarget: target }), { code: 'git_refused' })
  }
  assert.equal(place.git(far, 'for-each-ref'), '')
  await ask('push', { pushTarget: { remoteName: 'origin', branchName: 'elsewhere' } })
  assert.match(place.git(far, 'for-each-ref'), /refs\/heads\/elsewhere$/)
})

test('without a branch, and in the middle of a merge, there is nothing to pull or push', async t => {
  const { ask, git, put } = await opened(t)
  git('switch', '-q', '--detach')
  for (const method of ['push', 'pull']) await assert.rejects(ask(method), { message: /without a branch/ })
  git('switch', '-qc', 'other', 'main'); put('a.txt', '1'); git('commit', '-qam', '1')
  git('switch', '-q', 'main'); put('a.txt', '2'); git('commit', '-qam', '2')
  assert.throws(() => git('merge', 'other'))
  for (const method of ['push', 'pull']) await assert.rejects(ask(method), { message: /Finish or abort the merge in progress/ })
})

test('no password of an address reaches the page', () => {
  assert.equal(remoteReason({ code: 128, stderr: "hint: x\nTo https://me:pw@host/x\nfatal: unable to access 'https://me:pw@host/x/': 403\nfatal: at 'https://token@host/'\n" }),
    "fatal: unable to access 'https://host/x/': 403\nfatal: at 'https://host/'")
  assert.match(remoteReason({ stderr: '', stopped: 'timeout' }, 'The push'), /^fatal: The push did not finish in time/)
})
