// Throwing away changes: tracked files go back to what is staged, new ones to the Trash.
import assert from 'node:assert/strict'
import { existsSync, readFileSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fakeTrash, projects, scratch } from './repo-fixtures/git-scratch.mjs'
import { macOnly } from './platform.mjs'

async function opened(t, options) {
  const place = scratch(t), root = place.repository('shop'), bin = fakeTrash(place), page = projects(t, place, { trash: bin.trash, ...options })
  const { id } = (await page.ask('repo.add', { path: root })).repo
  const worktree = `id:${id}::${root}`, at = name => path.join(root, name)
  return { page, place, root, at, bin, read: name => readFileSync(at(name), 'utf8'), put: (name, text = name) => place.write(at(name), text),
    git: (...args) => place.git(root, ...args), status: () => place.git(root, 'status', '--porcelain', '-uall'),
    one: filePath => page.ask('git.discard', { worktree, filePath }),
    many: (...filePaths) => page.ask('git.bulkDiscard', { worktree, filePaths }),
    staged: (...stagedPaths) => page.ask('git.bulkDiscard', { worktree, filePaths: [], stagedPaths }) }
}

test('one file: back to what is staged, a deleted one is there again, a new one is in the Trash', async t => {
  const { at, bin, git, one, put, read, status } = await opened(t)
  put('b.txt'); git('add', '.'); git('commit', '-qm', 'second')
  put('a.txt', 'staged\n'); git('add', 'a.txt'); put('a.txt', 'more\n')
  rmSync(at('b.txt')); put('new [1].txt')
  assert.deepEqual(await one('a.txt'), { ok: true })
  assert.equal(read('a.txt'), 'staged\n')
  await one('b.txt'); await one('new [1].txt')
  assert.deepEqual([read('b.txt'), bin.names(), status()], ['b.txt', ['new [1].txt'], 'M  a.txt'])
  // Nothing left to throw away, and no other file touched.
  assert.deepEqual(await one('a.txt'), { ok: true })
  assert.equal(read('a.txt'), 'staged\n')
})

test('a file only announced to git goes to the Trash and out of the index; an ignored one is left alone', async t => {
  const { bin, git, one, put, read, status } = await opened(t)
  put('soon.txt'); git('add', '-N', 'soon.txt')
  await one('soon.txt')
  assert.deepEqual([bin.names(), status()], [['soon.txt'], ''])
  put('.gitignore', '.env\n'); put('.env', 'secret')
  await one('.env')
  assert.equal(read('.env'), 'secret')
})

test('many at once: what cannot be thrown away is named, the rest is done', async t => {
  const { at, bin, git, many, place, put, read } = await opened(t)
  put('b.txt'); git('add', '.'); git('commit', '-qm', 'second')
  put('a.txt', 'x')
  rmSync(at('b.txt')); put('b.txt/kept.txt'); put('new.txt'); place.repository('shop/inner')
  const { ok, refused } = await many('a.txt', 'b.txt', 'inner/', 'new.txt')
  assert.equal(ok, true)
  assert.deepEqual(refused.map(row => row.path).sort(), ['b.txt', 'inner/'])
  assert.match(refused.find(row => row.path === 'b.txt').reason, /in the way/)
  assert.deepEqual([read('a.txt'), read('b.txt/kept.txt'), existsSync(at('inner/a.txt')), bin.names()], ['one\ntwo\n', 'b.txt/kept.txt', true, ['new.txt']])
  // With the file that stood in the way in the same list, both are done.
  assert.deepEqual((await many('b.txt', 'b.txt/kept.txt')).refused, [])
  assert.equal(read('b.txt'), 'b.txt')
})

test('a link where a folder was does not lead the discard outside', async t => {
  const { at, git, many, place, put } = await opened(t)
  put('d/x.txt', 'in'); git('add', '.'); git('commit', '-qm', 'second')
  const outside = path.join(place.dir, 'outside')
  place.write(path.join(outside, 'x.txt'), 'safe')
  rmSync(at('d'), { recursive: true }); symlinkSync(outside, at('d'))
  assert.equal((await many('d/x.txt')).refused.length, 1)
  assert.equal(readFileSync(path.join(outside, 'x.txt'), 'utf8'), 'safe')
  for (const bad of ['../x', '.git/config', '']) await assert.rejects(many(bad), error => /invalid_relative_path|git_folder/.test(error.code))
})

test('a file in conflict is not touched, and a failing Trash is said', async t => {
  const { git, one, many, put, read } = await opened(t, { trash: async files => files.map(file => ({ file, reason: 'No room.' })) })
  git('switch', '-qc', 'other'); put('a.txt', 'theirs\n'); git('commit', '-qam', 'theirs')
  git('switch', '-q', 'main'); put('a.txt', 'ours\n'); git('commit', '-qam', 'ours')
  assert.throws(() => git('merge', 'other'))
  const before = read('a.txt')
  await assert.rejects(one('a.txt'), { code: 'discard_refused', message: /conflict/ })
  assert.equal(read('a.txt'), before)
  put('new.txt')
  assert.deepEqual((await many('new.txt')).refused, [{ path: 'new.txt', reason: 'new.txt could not be moved to the Trash: No room.' }])
  assert.equal(read('new.txt'), 'new.txt')
})

test('staged changes: thrown away, but edits made after staging survive', async t => {
  const { at, bin, git, put, read, staged, status } = await opened(t)
  for (const name of ['b.txt', 'c.txt', 'd.txt']) put(name)
  git('add', '.'); git('commit', '-qm', 'second')
  put('a.txt', 'staged\n'); put('new.txt'); put('b.txt', 'staged\n'); git('add', '.')
  put('b.txt', 'later\n'); git('rm', '-q', 'c.txt', 'd.txt'); put('d.txt', 'back')
  const answer = await staged('a.txt', 'new.txt', 'b.txt', 'c.txt', 'd.txt')
  assert.deepEqual(answer, { ok: true, discardedStaged: true, keptWorktreePaths: ['b.txt', 'd.txt'] })
  assert.deepEqual(['a.txt', 'b.txt', 'c.txt', 'd.txt'].map(read), ['one\ntwo\n', 'later\n', 'c.txt', 'back'])
  assert.deepEqual([bin.names(), existsSync(at('new.txt')), status()], [['new.txt'], false, 'M b.txt\n M d.txt'])
})

test('a staged change of upper and lower case loses no file', { skip: macOnly('needs case-insensitive file names') }, async t => {
  const { at, bin, git, staged } = await opened(t)
  renameSync(at('a.txt'), at('tmp')); renameSync(at('tmp'), at('A.txt'))
  git('rm', '-q', '--cached', 'a.txt'); git('add', 'A.txt')
  await staged('A.txt', 'a.txt')
  assert.deepEqual(bin.names(), [])
  assert.equal(readFileSync(at('A.txt'), 'utf8'), 'one\ntwo\n')
})
