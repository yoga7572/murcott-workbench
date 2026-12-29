import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'
import { macOnly } from './platform.mjs'

// The page's own rule for "try the next name" (desktop/src/shared/new-workspace/worktree-create-retry-policy.ts).
const retried = [/already exists locally/i, /already exists on a remote/i, /^Branch ".+" already exists\./i]
const isRetried = message => retried.some(pattern => pattern.test(message))

async function shop(t, options) {
  const place = scratch(t), root = place.repository('shop'), page = projects(t, place, options)
  const repo = (await page.ask('repo.add', { path: root })).repo
  page.announced.length = 0
  const rows = async () => (await page.ask('worktree.detectedList', { repo: repo.id })).worktrees
  const create = params => page.ask('worktree.create', { repo: repo.id, ...params })
  return { ...page, place, root, repo, rows, create, branches: () => place.git(root, 'branch', '--format=%(refname:short)').split('\n') }
}

test('worktrees come from git: the main one, linked ones, a detached one, and what happened outside', async t => {
  const { ask, place, root, repo, rows } = await shop(t)
  const side = path.join(place.dir, 'side'), loose = path.join(place.dir, 'loose')
  place.git(root, 'worktree', 'add', '-q', '-b', 'side', side)
  place.git(root, 'worktree', 'add', '-q', '--detach', loose)
  const head = place.git(root, 'rev-parse', 'HEAD')
  const listed = await ask('worktree.detectedList', { repo: 'id:' + repo.id })
  assert.deepEqual([listed.repoId, listed.repoKind, listed.authoritative, listed.source], [repo.id, 'git', true, 'git'])
  const [main, detached, linked] = listed.worktrees // after the main one, git sorts by path
  assert.deepEqual([main.id, main.path, main.head, main.branch, main.isMainWorktree, main.isBare, main.selectedCheckout, main.visible, main.displayName],
    [`${repo.id}::${root}`, root, head, 'refs/heads/main', true, false, true, true, 'main'])
  assert.deepEqual([linked.path, linked.branch, linked.isMainWorktree, linked.ownership, linked.visible],
    [side, 'refs/heads/side', false, 'external', false])
  assert.deepEqual([detached.path, detached.branch, detached.head, detached.displayName], [loose, '', head, 'shop'])
  assert.deepEqual((await ask('worktree.list', {})).worktrees.map(row => row.path), [root])
  await ask('repo.update', { repo: repo.id, updates: { externalWorktreeVisibility: 'show' } })
  assert.equal((await ask('worktree.list', { repo: repo.id })).totalCount, 3)
  place.git(root, 'worktree', 'remove', side)
  assert.equal((await rows()).length, 2)
})

test('a folder git can no longer read keeps the page from dropping its rows', async t => {
  const { ask, root, repo } = await shop(t)
  renameSync(root, root + '-moved')
  const listed = await ask('worktree.detectedList', { repo: repo.id })
  assert.deepEqual([listed.authoritative, listed.source, listed.worktrees], [false, 'metadata-fallback', []])
  assert.ok(listed.unavailableReason)
})

test('creating makes the folder and the branch, answers the new row, and says so', async t => {
  const { ask, announced, create, place, root, repo, rows } = await shop(t, { clock: () => 7 })
  const { worktree } = await create({ name: 'Fix login', comment: 'c' })
  assert.equal(worktree.path, path.join(place.home, 'murcott/workspaces/shop/Fix-login'))
  assert.deepEqual([worktree.branch, worktree.displayName, worktree.comment, worktree.createdAt, worktree.baseRef, worktree.visible, worktree.ownership],
    ['refs/heads/Fix-login', 'Fix login', 'c', 7, 'main', true, 'murcott-managed'])
  assert.ok(existsSync(path.join(worktree.path, 'a.txt')))
  assert.deepEqual(announced, [{ type: 'worktreesChanged', repoId: repo.id }])
  assert.deepEqual((await rows())[1], worktree)
  assert.equal(place.git(root, 'for-each-ref', '--format=%(upstream)', 'refs/heads/Fix-login'), '')
  assert.equal((await ask('worktree.list', {})).totalCount, 2)
})

test('an existing branch is opened when asked, and only when no other worktree has it', async t => {
  const { create, place, root } = await shop(t)
  place.git(root, 'commit', '-q', '--allow-empty', '-m', 'second')
  place.git(root, 'branch', 'old', 'HEAD~1')
  const { worktree } = await create({ name: 'old', branchNameOverride: 'old', branchIntent: 'open-existing-v2', baseBranch: 'old' })
  assert.equal(worktree.head, place.git(root, 'rev-parse', 'old'))
  await assert.rejects(create({ name: 'again', branchNameOverride: 'old', branchIntent: 'open-existing-v2' }), /already checked out at/)
  await assert.rejects(create({ name: 'none', branchNameOverride: 'none', branchIntent: 'open-existing-v2' }), /was not found locally/)
})

test('name conflicts are worded so the page tries the next name, and leave nothing behind', async t => {
  const { announced, create, place, root, branches, rows } = await shop(t)
  place.git(root, 'branch', 'taken')
  place.git(root, 'commit', '-q', '--allow-empty', '-m', 'second')
  mkdirSync(path.join(place.home, 'murcott/workspaces/shop/folder'), { recursive: true })
  place.git(root, 'remote', 'add', 'origin', path.join(place.dir, 'nowhere'))
  place.git(root, 'update-ref', 'refs/remotes/origin/published', 'HEAD~1')
  for (const name of ['taken', 'folder', 'published', 'main']) {
    await assert.rejects(create({ name }), error => isRetried(error.message) || assert.fail(name + ': ' + error.message))
  }
  assert.deepEqual(branches(), ['main', 'taken'])
  assert.equal((await rows()).length, 1)
  assert.deepEqual(announced, [])
  assert.equal((await create({ name: 'taken-2' })).worktree.branch, 'refs/heads/taken-2')
})

test('a branch name of a different case conflicts too', { skip: macOnly('branch names are folded on macOS') }, async t => {
  const { announced, create, place, root, branches, rows } = await shop(t)
  place.git(root, 'branch', 'taken')
  place.git(root, 'commit', '-q', '--allow-empty', '-m', 'second')
  await assert.rejects(create({ name: 'TAKEN' }), error => isRetried(error.message) || assert.fail('TAKEN: ' + error.message))
  assert.deepEqual(branches(), ['main', 'taken'])
  assert.equal((await rows()).length, 1)
  assert.deepEqual(announced, [])
})

test('starting from the remote branch of the same name follows it', async t => {
  const { ask, create, place, root } = await shop(t)
  place.git(root, 'remote', 'add', 'origin', path.join(place.dir, 'nowhere'))
  place.git(root, 'update-ref', 'refs/remotes/origin/published', 'HEAD')
  const { worktree } = await create({ name: 'published', baseBranch: 'refs/remotes/origin/published' })
  assert.deepEqual(await ask('git.upstreamStatus', { worktree: 'id:' + worktree.id }),
    { hasUpstream: true, upstreamName: 'origin/published', ahead: 0, behind: 0 })
})

test('names and starting points git would misread are refused before anything is made', async t => {
  const { create, branches, place, ask } = await shop(t)
  await assert.rejects(create({ name: '///' }), { code: 'invalid_name' })
  await assert.rejects(create({ name: 'x', branchNameOverride: '--force' }), { code: 'invalid_branch' })
  await assert.rejects(create({ name: 'x', branchNameOverride: 'a..b' }), { code: 'invalid_branch' })
  await assert.rejects(create({ name: 'x', baseBranch: '--orphan' }), { code: 'base_not_found' })
  await assert.rejects(create({ name: 'x', sparseCheckout: { directories: ['a'] } }), { code: 'unsupported' })
  assert.deepEqual(branches(), ['main'])
  const { worktree } = await create({ name: '../../escape' })
  assert.equal(path.dirname(worktree.path), path.join(place.home, 'murcott/workspaces/shop'))
  const empty = (await ask('repo.add', { path: place.repository('empty', { commit: false }) })).repo.id
  await assert.rejects(ask('worktree.create', { repo: empty, name: 'x' }), /no commits yet/)
})

test('a failing post-checkout hook leaves a workspace with a warning, not an error', async t => {
  const { create, root } = await shop(t), hook = path.join(root, '.git/hooks/post-checkout')
  mkdirSync(path.dirname(hook), { recursive: true })
  writeFileSync(hook, '#!/bin/sh\necho no >&2\nexit 1\n')
  chmodSync(hook, 0o755)
  const made = await create({ name: 'hooked' })
  assert.equal(made.worktree.branch, 'refs/heads/hooked')
  assert.match(made.warning, /was created/)
})

test('deleting a clean workspace removes the folder and its unused branch, and says so', async t => {
  const { ask, announced, create, branches, rows } = await shop(t)
  const { worktree } = await create({ name: 'done' })
  announced.length = 0
  const answer = await ask('worktree.rm', { worktree: 'id:' + worktree.id })
  assert.deepEqual(answer, { removed: true, branchDeleted: true, branchDeleteOutcome: 'deleted' })
  assert.equal(existsSync(worktree.path), false)
  assert.deepEqual(branches(), ['main'])
  assert.equal(announced.length, 1)
  assert.equal((await rows()).length, 1)
  // Made again at the same place, it starts without the old notes.
  assert.equal((await create({ name: 'done' })).worktree.comment, '')
})

test('changes that are not committed stop a deletion unless it is forced', async t => {
  const { ask, announced, create, place } = await shop(t)
  const { worktree } = await create({ name: 'busy' }), selector = { worktree: 'id:' + worktree.id }
  // Hiding untracked files in the user's settings must not make them count as nothing.
  place.git(worktree.path, 'config', 'status.showUntrackedFiles', 'no')
  announced.length = 0
  for (const file of ['new.txt', 'a.txt']) {
    writeFileSync(path.join(worktree.path, file), 'mine')
    await assert.rejects(ask('worktree.rm', selector), { message: 'Worktree has uncommitted or untracked changes.' })
    assert.equal(readFileSync(path.join(worktree.path, file), 'utf8'), 'mine')
  }
  assert.deepEqual(announced, [])
  assert.equal((await ask('worktree.rm', { ...selector, force: true })).removed, true)
  assert.equal(existsSync(worktree.path), false)
})

test('the main worktree, a locked one and one that holds another are never deleted, forced or not', async t => {
  const { ask, create, place, root, repo } = await shop(t)
  const { worktree } = await create({ name: 'outer' })
  const inner = path.join(worktree.path, 'inner'), locked = path.join(place.dir, 'locked')
  place.git(root, 'worktree', 'add', '-q', '-b', 'inner', inner)
  place.git(root, 'worktree', 'add', '-q', '-b', 'locked', locked)
  place.git(root, 'worktree', 'lock', '--reason', 'usb', locked)
  for (const [target, message] of [[root, /protected worktree path/], [worktree.path, /contains another registered worktree/],
    [locked, /Worktree is locked by Git\. Lock reason: usb\./]]) {
    await assert.rejects(ask('worktree.rm', { worktree: `id:${repo.id}::${target}`, force: true }), message)
    assert.ok(existsSync(target))
  }
})

test('a project added at a linked worktree of an unknown repository cannot lose either folder', async t => {
  const place = scratch(t), root = place.repository('shop'), side = path.join(place.dir, 'side')
  place.git(root, 'worktree', 'add', '-q', '-b', 'side', side)
  const { ask } = projects(t, place), { repo } = await ask('repo.add', { path: side })
  assert.equal(repo.path, side)
  for (const target of [root, side]) {
    await assert.rejects(ask('worktree.rm', { worktree: `id:${repo.id}::${target}`, force: true }), { code: 'main_worktree' })
  }
})

test('a workspace whose folder is already gone is taken off git\'s list', async t => {
  const { ask, create, rows, branches } = await shop(t), { worktree } = await create({ name: 'lost' })
  const selector = { worktree: 'id:' + worktree.id, requireMissingCheckout: true }
  await assert.rejects(ask('worktree.rm', selector), { code: 'checkout_present' })
  renameSync(worktree.path, worktree.path + '-elsewhere')
  assert.equal((await ask('worktree.rm', selector)).removed, true)
  assert.equal((await rows()).length, 1)
  assert.ok(existsSync(worktree.path + '-elsewhere'))
  assert.deepEqual(branches(), ['main'])
})

test('a folder that is not a worktree is left on disk; commits on no branch are named', async t => {
  const { ask, place, root, repo } = await shop(t)
  const plain = path.join(place.dir, 'plain'), loose = path.join(place.dir, 'loose')
  mkdirSync(plain)
  const forgotten = await ask('worktree.rm', { worktree: `id:${repo.id}::${plain}`, force: true })
  assert.match(forgotten.warning, /left on disk/)
  assert.ok(existsSync(plain))
  place.git(root, 'worktree', 'add', '-q', '--detach', loose)
  place.git(loose, 'commit', '-q', '--allow-empty', '-m', 'only here')
  const head = place.git(loose, 'rev-parse', 'HEAD')
  const answer = await ask('worktree.rm', { worktree: `id:${repo.id}::${loose}` })
  assert.deepEqual([answer.branchDeleteOutcome, answer.unsavedDetachedHead], ['detached', head])
})

test('notes on a workspace are kept, an empty name follows the branch again, and order is by rank', async t => {
  const { ask, announced, create, rows, repo, root } = await shop(t, { clock: () => 100_000 })
  const { worktree } = await create({ name: 'one' }), selector = { worktree: 'id:' + worktree.id }
  announced.length = 0
  const set = (await ask('worktree.set', { ...selector, displayName: ' Mine ', isPinned: true })).worktree
  assert.deepEqual([set.displayName, set.displayNameMode, set.isPinned], ['Mine', 'fixed', true])
  assert.equal(announced.length, 1)
  await ask('worktree.set', { ...selector, isPinned: true })
  assert.equal(announced.length, 1)
  assert.equal((await ask('worktree.set', { ...selector, displayName: '' })).worktree.displayName, 'one')
  await assert.rejects(ask('worktree.set', { ...selector, isPinned: 'yes' }), { code: 'invalid_argument' })
  await assert.rejects(ask('worktree.set', { worktree: `id:${repo.id}::/nowhere` }), { code: 'selector_not_found' })
  announced.length = 0
  const orderedIds = [worktree.id, `${repo.id}::${root}`]
  assert.deepEqual(await ask('worktree.persistSortOrder', { orderedIds }), { updated: 2 })
  assert.deepEqual(announced, [{ type: 'worktreesChanged', repoId: repo.id, sortOrderOnly: true,
    sortOrders: [{ worktreeId: orderedIds[0], sortOrder: 100_000 }, { worktreeId: orderedIds[1], sortOrder: 99_000 }] }])
  assert.deepEqual(await ask('worktree.persistSortOrder', { orderedIds }), { updated: 0 })
  assert.deepEqual((await rows()).map(row => row.sortOrder), [99_000, 100_000])
})

test('what is not done yet answers with an empty value of the right shape', async t => {
  const { ask, repo } = await shop(t)
  assert.deepEqual(await ask('worktree.lineageList', {}), { lineage: {}, workspaceLineage: {}, crossStoreLineage: {} })
  assert.deepEqual(await ask('worktree.listRetiredNames', { repo: repo.id }),
    { retiredNamesByRepo: { [repo.id]: [] }, retiredNameTiersByRepo: { [repo.id]: 0 } })
  assert.deepEqual(await ask('repo.sparsePresets', { repo: repo.id }), { presets: [] })
  assert.deepEqual(await ask('repo.hooksCheck', { repo: repo.id }), { status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false })
  assert.equal(await ask('worktree.prefetchCreateBase', { repo: repo.id, baseBranch: 'main' }), null)
})
