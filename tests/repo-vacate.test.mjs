// What runs in a folder is ended before the folder goes, and not for a removal that git would refuse.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function shop(t) {
  const place = scratch(t), root = place.repository('shop'), log = [], x = { place, root, log, fail: null }
  const vacate = async of => {
    log.push(['vacate', of, x.path && existsSync(x.path)])
    if (x.fail) throw x.fail
    return { release: () => log.push(['release', x.path && existsSync(x.path)]), forget: () => log.push(['forget']) }
  }
  x.ask = projects(t, place, { vacate }).ask
  x.repo = (await x.ask('repo.add', { path: root })).repo
  const { worktree } = await x.ask('worktree.create', { repo: x.repo.id, name: 'side' })
  Object.assign(x, { id: worktree.id, path: worktree.path })
  x.remove = more => x.ask('worktree.rm', { worktree: 'id:' + worktree.id, ...more })
  return x
}

test('the programs end while the folder is still there, and are held until it is gone', async t => {
  const x = await shop(t)
  assert.equal((await x.remove()).removed, true)
  assert.deepEqual(x.log, [['vacate', x.id, true], ['forget'], ['release', false]])
})

test('nothing is ended for a removal that is refused', async t => {
  const x = await shop(t), { git } = x.place
  writeFileSync(path.join(x.path, 'new.txt'), 'mine')
  git(x.path, 'config', 'status.showUntrackedFiles', 'no')
  await assert.rejects(x.remove(), { code: 'worktree_dirty' })
  await assert.rejects(x.remove({ requireMissingCheckout: true, force: true }), { code: 'checkout_present' })
  git(x.root, 'worktree', 'lock', x.path)
  await assert.rejects(x.remove({ force: true }), { code: 'worktree_locked' })
  git(x.root, 'worktree', 'unlock', x.path)
  await assert.rejects(x.ask('worktree.rm', { worktree: `id:${x.repo.id}::${x.root}`, force: true }), { code: 'main_worktree' })
  assert.deepEqual(x.log, [])
  assert.equal((await x.remove({ force: true })).removed, true)
  assert.equal(x.log[0][0], 'vacate')
})

test('git refuses a worktree with a submodule in it, and so it is asked about before; one only named does not count', async t => {
  const x = await shop(t), { git } = x.place, inner = path.join(x.path, 'inner')
  git(x.path, 'clone', '-q', x.root, inner)
  git(x.path, 'add', 'inner'); git(x.path, 'commit', '-qm', 'a submodule')
  assert.throws(() => git(x.root, 'worktree', 'remove', x.path), /submodules/, 'git itself')
  await assert.rejects(x.remove(), { code: 'worktree_submodules' })
  assert.deepEqual(x.log, [])
  rmSync(path.join(inner, '.git'), { recursive: true }); rmSync(path.join(inner, 'a.txt'))
  assert.equal((await x.remove()).removed, true)
})

test('a program that will not end keeps the folder and the project', async t => {
  const x = await shop(t)
  x.fail = Error('still there')
  await assert.rejects(x.remove({ force: true }))
  assert.ok(existsSync(x.path))
  await assert.rejects(x.ask('repo.rm', { repo: x.repo.id }))
  assert.equal((await x.ask('repo.list')).repos.length, 1)
  x.fail = null
  assert.equal((await x.ask('repo.rm', { repo: x.repo.id })).removed, true)
  assert.deepEqual(x.log.slice(-3), [['vacate', { repoId: x.repo.id }, true], ['forget'], ['release', true]])
  assert.ok(existsSync(x.path), 'only Murcott forgets the project')
})
