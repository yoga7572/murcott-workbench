import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t) {
  const place = scratch(t), root = place.repository('shop'), page = projects(t, place)
  const { id } = (await page.ask('repo.add', { path: root })).repo
  const worktree = `id:${id}::${root}`
  return { ...page, place, root, worktree, status: params => page.ask('git.status', { worktree, ...params }) }
}
const find = (status, name, area) => status.entries.find(entry => entry.path === name && entry.area === area)

test('a clean checkout: no entries, its branch and commit, nothing to compare with', async t => {
  const { status, place, root } = await opened(t)
  assert.deepEqual(await status(), { entries: [], conflictOperation: 'unknown', head: place.git(root, 'rev-parse', 'HEAD'),
    branch: 'refs/heads/main', upstreamStatus: { hasUpstream: false, ahead: 0, behind: 0 } })
})

test('staged, unstaged, untracked and renamed files, with line counts and awkward names', async t => {
  const { status, place, root } = await opened(t)
  place.write(path.join(root, 'old name.txt'), '1\n2\n3\n4\n5\n')
  place.git(root, 'add', '.')
  place.git(root, 'commit', '-qm', 'second')
  place.git(root, 'mv', 'old name.txt', '新 名.txt')
  place.write(path.join(root, 'a.txt'), 'one\ntwo\nthree\n')
  place.git(root, 'add', 'a.txt')
  place.write(path.join(root, 'a.txt'), 'one\n')
  place.write(path.join(root, 'dir/new\nline.txt'), 'x\ny')
  const got = await status(), { indexOid, ...staged } = find(got, 'a.txt', 'staged')
  assert.match(indexOid, /^[0-9a-f]{40}$/)
  assert.deepEqual(staged, { path: 'a.txt', status: 'modified', area: 'staged', added: 1, removed: 0 })
  const unstaged = find(got, 'a.txt', 'unstaged')
  assert.deepEqual([unstaged.status, unstaged.added, unstaged.removed], ['modified', 0, 2])
  const renamed = find(got, '新 名.txt', 'staged')
  assert.deepEqual([renamed.status, renamed.oldPath, renamed.added], ['renamed', 'old name.txt', 0])
  assert.deepEqual(find(got, 'dir/new\nline.txt', 'untracked'),
    { path: 'dir/new\nline.txt', status: 'untracked', area: 'untracked', added: 2, removed: 0 })
  assert.equal(got.entries.length, 4)
  assert.equal(find(await status({ includeLineStats: false }), 'a.txt', 'staged').added, undefined)
})

test('a merge that stopped names the operation and each conflict', async t => {
  const { status, place, root } = await opened(t)
  place.git(root, 'checkout', '-qb', 'other')
  place.write(path.join(root, 'a.txt'), 'other\n')
  place.git(root, 'commit', '-qam', 'other')
  place.git(root, 'checkout', '-q', 'main')
  place.write(path.join(root, 'a.txt'), 'main\n')
  place.git(root, 'commit', '-qam', 'main')
  assert.throws(() => place.git(root, 'merge', 'other'))
  const got = await status()
  assert.equal(got.conflictOperation, 'merge')
  assert.deepEqual(got.entries, [{ path: 'a.txt', area: 'unstaged', status: 'modified',
    conflictKind: 'both_modified', conflictStatus: 'unresolved' }])
})

test('ahead and behind come from the refs already here, also when only the own-name branch was published', async t => {
  const { ask, status, place, root, worktree } = await opened(t)
  place.git(root, 'remote', 'add', 'origin', path.join(place.dir, 'nowhere'))
  place.git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD')
  place.git(root, 'commit', '-q', '--allow-empty', '-m', 'ahead')
  const expected = { hasUpstream: true, upstreamName: 'origin/main', ahead: 1, behind: 0 }
  assert.deepEqual((await status()).upstreamStatus, expected)
  place.git(root, 'branch', '-q', '--set-upstream-to=origin/main')
  assert.deepEqual((await status()).upstreamStatus, expected)
  assert.deepEqual(await ask('git.upstreamStatus', { worktree }), expected)
  place.git(root, 'checkout', '-q', '--detach')
  const detached = await status()
  assert.equal('branch' in detached, false)
  assert.equal(detached.upstreamStatus.hasUpstream, false)
})

test('ignored files only when asked; too many changes are cut and said so', async t => {
  const { status, place, root } = await opened(t)
  place.write(path.join(root, '.gitignore'), '*.log\n')
  place.write(path.join(root, 'x.log'), '')
  assert.equal('ignoredPaths' in await status(), false)
  assert.deepEqual((await status({ includeIgnored: true })).ignoredPaths, ['x.log'])
  for (let n = 0; n < 1001; n += 1) writeFileSync(path.join(root, 'n' + n), '')
  const got = await status()
  assert.deepEqual([got.entries.length, got.didHitLimit, got.statusLength], [1000, true, 1002])
})

test('a checkout git cannot read is an empty list with a reason; an unknown one is an error', async t => {
  const { ask, status, place, root, worktree } = await opened(t)
  const side = path.join(place.dir, 'side')
  place.git(root, 'worktree', 'add', '-q', '-b', 'side', side)
  rmSync(side, { recursive: true })
  const got = await ask('git.status', { worktree: worktree.replace(root, side) })
  assert.deepEqual(got.entries, [])
  assert.ok(got.readError)
  await assert.rejects(ask('git.status', { worktree: worktree + '/no' }), { code: 'selector_not_found' })
  assert.equal((await status()).readError, undefined)
})

test('as a subscription it answers once and stays open', async t => {
  const { stream, worktree } = await opened(t)
  const got = await stream('git.status', { worktree })
  assert.equal(got.length, 1)
  assert.equal(got[0].result.branch, 'refs/heads/main')
  assert.equal(got[0]._meta.source, 'real')
})
