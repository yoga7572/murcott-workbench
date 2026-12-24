import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { appendFileSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t) {
  const place = scratch(t), root = place.repository('shop'), page = projects(t, place)
  const { id } = (await page.ask('repo.add', { path: root })).repo
  const id_ = `${id}::${root}`, worktree = 'id:' + id_
  return { ...page, place, root, id: id_, worktree,
    dir: (relativePath, more) => page.ask('files.readDir', { worktree, relativePath, ...more }),
    read: relativePath => page.ask('files.read', { worktree, relativePath }) }
}
async function until(check, what) {
  for (let n = 0; n < 200; n += 1) { const found = check(); if (found) return found; await wait(25) }
  assert.fail('never happened: ' + what)
}

test('a folder lists everything in it, folders first; which of it git ignores is a second question', async t => {
  const { ask, dir, place, root, worktree } = await opened(t)
  for (const name of ['p10.txt', 'p2.txt', 'src/x.mjs', 'build/out.js', '.env']) place.write(path.join(root, name), '')
  place.write(path.join(root, '.gitignore'), 'build/\n.env\n')
  const listed = await dir('')
  assert.deepEqual(listed.map(entry => entry.name),
    ['.git', 'build', 'src', '.env', '.gitignore', 'a.txt', 'p2.txt', 'p10.txt'])
  assert.deepEqual(listed[2], { name: 'src', isDirectory: true, isSymlink: false })
  assert.deepEqual(await dir('src/'), [{ name: 'x.mjs', isDirectory: false, isSymlink: false }])
  assert.deepEqual(await ask('git.checkIgnored', { worktree, paths: ['build', 'src', '.env', 'build/out.js', 'a.txt'] }),
    ['build', '.env', 'build/out.js'])
  assert.deepEqual(await ask('git.checkIgnored', { worktree, paths: ['a.txt'] }), [])
  assert.deepEqual(await ask('git.checkIgnored', { worktree, paths: [] }), [])
  await assert.rejects(dir('a.txt'), { code: 'not_a_directory' })
  await assert.rejects(dir('none'), /ENOENT/)
})

test('one path behind a link does not cost the others their answer', async t => {
  const { ask, place, root, worktree } = await opened(t)
  place.write(path.join(root, '.gitignore'), '*.log\n')
  place.write(path.join(root, 'real/x.log'), '')
  symlinkSync('real', path.join(root, 'alias'))
  assert.deepEqual(await ask('git.checkIgnored', { worktree, paths: ['alias/x.log', 'real/x.log'] }), ['real/x.log'])
})

test('a text file is read whole, a long one is cut between characters and says so', async t => {
  const { id, place, read, root } = await opened(t)
  assert.deepEqual(await read('a.txt'), { worktree: id, relativePath: 'a.txt', content: 'one\ntwo\n', truncated: false, byteLength: 8 })
  place.write(path.join(root, 'long.txt'), 'x' + '字'.repeat(200_000))
  const long = await read('long.txt')
  assert.equal(long.truncated, true)
  assert.match(long.content, /^x字+$/)
  assert.ok(Buffer.byteLength(long.content) <= 512 * 1024)
})

test('binary files are refused with the word the page waits for', async t => {
  const { place, read, root } = await opened(t)
  place.write(path.join(root, 'pic.png'), 'text, but named like a picture')
  writeFileSync(path.join(root, 'data'), Buffer.from([65, 0, 66]))
  for (const name of ['pic.png', 'data']) await assert.rejects(read(name), { code: 'binary_file', message: 'binary_file' })
  await assert.rejects(read('none.txt'), /ENOENT/)
  execFileSync('mkfifo', [path.join(root, 'pipe')])
  await assert.rejects(read('pipe'), { code: 'not_a_file' })
})

test('nothing outside the worktree is listed, read or compared, however it is spelled', async t => {
  const { ask, dir, read, place, root, worktree } = await opened(t)
  place.write(path.join(place.dir, 'secret/key.txt'), 'secret')
  place.write(path.join(place.dir, 'shop-other/key.txt'), 'secret') // its path starts like the worktree's
  symlinkSync(path.join(place.dir, 'secret'), path.join(root, 'out'))
  symlinkSync(path.join(place.dir, 'secret/key.txt'), path.join(root, 'key.txt'))
  symlinkSync('../shop-other', path.join(root, 'near'))
  for (const wrong of ['../secret/key.txt', '/etc/hosts', path.join(root, 'a.txt'), 'a/../../secret/key.txt', './a.txt', 'a//b', 'a\0b']) {
    await assert.rejects(read(wrong), { code: 'invalid_relative_path' }, wrong)
    await assert.rejects(dir(wrong), { code: 'invalid_relative_path' }, wrong)
    await assert.rejects(ask('git.diff', { worktree, filePath: wrong, staged: false }), { code: 'invalid_relative_path' }, wrong)
    await assert.rejects(ask('git.checkIgnored', { worktree, paths: ['a.txt', wrong] }), { code: 'invalid_relative_path' }, wrong)
  }
  for (const link of ['out/key.txt', 'key.txt', 'near/key.txt']) {
    await assert.rejects(read(link), { code: 'path_outside_worktree' }, link)
  }
  for (const link of ['out', 'near']) {
    await assert.rejects(dir(link), { code: 'path_outside_worktree' }, link)
    await assert.rejects(ask('git.diff', { worktree, filePath: link + '/key.txt', staged: false }), { code: 'path_outside_worktree' }, link)
  }
  // The link itself belongs to the worktree: its diff is where it points, as git keeps it.
  const link = await ask('git.diff', { worktree, filePath: 'key.txt', staged: false })
  assert.equal(link.modifiedContent, path.join(place.dir, 'secret/key.txt'))
  const listed = await dir('', { followSymlinks: true })
  assert.deepEqual(listed.find(entry => entry.name === 'out'), { name: 'out', isDirectory: false, isSymlink: true })
})

test('links that stay inside are followed', async t => {
  const { dir, read, place, root } = await opened(t)
  place.write(path.join(root, 'src/x.txt'), 'x')
  symlinkSync('src', path.join(root, 'alias'))
  assert.equal((await read('alias/x.txt')).content, 'x')
  const kind = async more => (await dir('', more)).find(entry => entry.name === 'alias').isDirectory
  assert.deepEqual([await kind(), await kind({ followSymlinks: true })], [false, true])
})

test('changes are announced in batches, not those inside .git, and nothing is after the end', async t => {
  const { ask, got, place, root, service, stream, worktree } = await opened(t)
  const [ready] = await stream('files.watch', { worktree, batchCadence: 'interval' })
  assert.equal(ready.result.type, 'ready')
  assert.equal(service.watching, 1)
  const heard = () => got.filter(answer => answer.id === ready.id && answer.result.type === 'changed').flatMap(answer => answer.result.events)
  const about = (name, kind) => () => heard().find(event => event.absolutePath === path.join(root, name) && event.kind === kind)
  // The system starts reporting a moment after it is asked to.
  for (let n = 0; n < 40 && !about('first', 'create')(); n += 1) { rmSync(path.join(root, 'first'), { force: true }); place.write(path.join(root, 'first'), ''); await wait(150) }
  appendFileSync(path.join(root, 'a.txt'), 'more\n')
  mkdirSync(path.join(root, 'folder'))
  await until(() => heard().some(event => event.absolutePath === path.join(root, 'a.txt')), 'a changed file')
  assert.equal((await until(about('folder', 'create'), 'a new folder')).isDirectory, true)
  renameSync(path.join(root, 'a.txt'), path.join(root, 'folder/b.txt'))
  await until(about('a.txt', 'delete'), 'the old name going')
  await until(about('folder/b.txt', 'create'), 'the new name coming')
  assert.equal(got.find(answer => answer.result?.type === 'changed').result.worktree, worktree)
  place.git(root, 'add', '-A')
  await wait(400)
  assert.deepEqual(heard().filter(event => event.absolutePath.includes('/.git')), [])

  assert.deepEqual(await ask('files.unwatch', { subscriptionId: ready.result.subscriptionId }), { unsubscribed: true })
  assert.equal(service.watching, 0)
  assert.equal(got.filter(answer => answer.id === ready.id).at(-1).result.type, 'end')
  const before = got.length
  place.write(path.join(root, 'late.txt'), '')
  await wait(400)
  assert.equal(got.length, before)
  assert.deepEqual(await ask('files.unwatch', { subscriptionId: 'gone' }), { unsubscribed: true })
})

test('a page that leaves and a host that closes both let go of the watcher', async t => {
  const { close, connection, service, stream, worktree } = await opened(t)
  await stream('files.watch', { worktree })
  assert.equal(service.watching, 1)
  connection.onClose()
  assert.equal(service.watching, 0)
  const second = await opened(t)
  await second.stream('files.watch', { worktree: second.worktree })
  second.close()
  assert.equal(second.service.watching, 0)
  close()
})
