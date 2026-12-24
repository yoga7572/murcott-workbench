// What runs in a folder is ended before the folder goes, and not for a removal that git would refuse.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { assemble } from '../core/rpc/assemble.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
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

test('the archive script comes first, then the programs end, then folder and merged branch go; links Murcott made do not count', async t => {
  const x = await shop(t), { git } = x.place, shared = path.join(x.place.dir, 'shared')
  x.place.write(path.join(shared, 'dep.js'), 'dep'); x.place.write(path.join(x.root, 'deep/kept.txt'), 'x')
  symlinkSync(shared, path.join(x.root, 'deep/linked'))
  await x.ask('repo.update', { repo: x.repo.id, updates: { symlinkPaths: ['deep/linked'],
    hookSettings: { scripts: { archive: 'exit 3' }, commandSourcePolicy: 'local-only' } } })
  const { worktree } = await x.ask('worktree.create', { repo: x.repo.id, name: 'linked' }), link = path.join(worktree.path, 'deep/linked')
  const remove = more => x.ask('worktree.rm', { worktree: 'id:' + worktree.id, ...more })
  x.path = worktree.path
  assert.equal(readlinkSync(link), path.join(x.root, 'deep/linked'))
  await assert.rejects(remove({ runHooks: true }), { code: 'worktree_archive_hook_failed' })
  writeFileSync(path.join(worktree.path, 'deep/new.txt'), 'mine')
  await assert.rejects(remove(), { code: 'worktree_dirty' })
  rmSync(path.join(worktree.path, 'deep/new.txt'))
  assert.deepEqual(x.log, [], 'nothing is ended for either refusal')
  x.fail = Error('still there')
  await assert.rejects(remove())
  assert.equal(readlinkSync(link), path.join(x.root, 'deep/linked'), 'the link is still there for what still runs')
  assert.notEqual(git(x.root, 'branch', '--list', 'linked'), '')
  x.fail = null; x.log.length = 0
  const answer = await remove()
  assert.deepEqual([answer.removed, answer.branchDeleted], [true, true])
  assert.deepEqual(x.log, [['vacate', worktree.id, true], ['forget'], ['release', false]])
  assert.ok(existsSync(path.join(shared, 'dep.js')))
})

test('the whole host asks its own terminals what a removal would end', async t => {
  const place = scratch(t), root = place.repository('shop'), host = createRpcHost(), got = new Map()
  // The stand-in terminals run no program and say so: what is in them cannot be told.
  const parts = await assemble(host, { stateDir: place.dir, env: { ...place.env, MURCOTT_TERMINALS: 'echo' } })
  t.after(() => parts.close())
  const line = host.connection({ sendText: text => { const m = JSON.parse(text); got.set(m.id, m) }, sendBinary() {} })
  t.after(() => line.onClose())
  let last = 0
  const ask = async (method, params) => {
    const id = String(++last)
    await line.onText(JSON.stringify({ id, method, params }))
    assert.ok(got.get(id).ok, JSON.stringify(got.get(id).error))
    return got.get(id).result
  }
  const { repo } = await ask('repo.add', { path: root }), worktree = `id:${repo.id}::${root}`
  assert.equal((await ask('git.atRiskLocalFiles', { worktree })).running, undefined)
  await ask('session.tabs.createTerminal', { worktree })
  assert.deepEqual((await ask('git.atRiskLocalFiles', { worktree })).running, { names: [], complete: false })
})
