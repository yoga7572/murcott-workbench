// Renaming, moving, duplicating and deleting from the file tree.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createTrash } from '../core/repo/trash.mjs'
import { fakeTrash, projects, scratch } from './repo-fixtures/git-scratch.mjs'

const here = { expectedExecutionHostId: 'local' }
async function opened(t, options) {
  const place = scratch(t), root = place.repository('shop'), bin = fakeTrash(place), page = projects(t, place, { trash: bin.trash, ...options })
  const { id } = (await page.ask('repo.add', { path: root })).repo
  const worktree = `id:${id}::${root}`, at = name => path.join(root, name)
  return { page, place, root, worktree, at, bin, read: name => readFileSync(at(name), 'utf8'), put: (name, text = name) => place.write(at(name), text),
    move: (oldRelativePath, newRelativePath) => page.ask('files.rename', { ...here, worktree, oldRelativePath, newRelativePath }),
    copy: (sourceRelativePath, destinationRelativePath) => page.ask('files.copy', { ...here, worktree, sourceRelativePath, destinationRelativePath }),
    remove: (relativePath, recursive) => page.ask('files.delete', { ...here, worktree, relativePath, recursive }) }
}
const drafts = dir => readdirSync(dir, { recursive: true }).filter(name => name.includes('.murcott-save-'))

test('a file and a folder take a new name or place, with what is in them', async t => {
  const { at, move, put, read } = await opened(t)
  assert.deepEqual(await move('a.txt', 'b.txt'), { ok: true })
  assert.deepEqual([existsSync(at('a.txt')), read('b.txt')], [false, 'one\ntwo\n'])
  put('dir/in/x.txt')
  await move('dir', 'lib')
  await move('b.txt', 'lib/new/b.txt')
  assert.deepEqual([read('lib/in/x.txt'), read('lib/new/b.txt'), existsSync(at('dir'))], ['dir/in/x.txt', 'one\ntwo\n', false])
  assert.deepEqual(await move('lib', 'lib'), { ok: true })
  await move('lib/in/x.txt', 'lib/in/X.txt')
  assert.deepEqual(readdirSync(at('lib/in')), ['X.txt'])
})

test('a name that is taken stays, also an empty folder and a second name of the same file', async t => {
  const { at, copy, move, put, read, root } = await opened(t)
  put('b.txt', 'mine')
  mkdirSync(at('empty')); mkdirSync(at('other'))
  linkSync(at('a.txt'), at('twin.txt'))
  for (const attempt of [() => move('a.txt', 'b.txt'), () => move('a.txt', 'empty'), () => move('other', 'empty'), () => move('a.txt', 'twin.txt'),
    () => copy('a.txt', 'b.txt'), () => copy('other', 'empty'), () => copy('a.txt', 'a.txt')]) {
    await assert.rejects(attempt, { code: 'path_exists', message: /already exists in this location$/ })
  }
  assert.deepEqual([read('a.txt'), read('b.txt'), readdirSync(root).sort()], ['one\ntwo\n', 'mine', ['.git', 'a.txt', 'b.txt', 'empty', 'other', 'twin.txt']])
})

test('a copy has the same content, mode and links, and a failed one leaves nothing behind', async t => {
  const { at, copy, put, read, root } = await opened(t)
  put('dir/run.sh', 'x'); chmodSync(at('dir/run.sh'), 0o755); symlinkSync('run.sh', at('dir/link'))
  assert.deepEqual(await copy('dir', 'sub/dir copy'), { ok: true })
  assert.deepEqual([read('sub/dir copy/run.sh'), statSync(at('sub/dir copy/run.sh')).mode & 0o777, readlinkSync(at('sub/dir copy/link'))], ['x', 0o755, 'run.sh'])
  await copy('a.txt', 'a copy.txt')
  writeFileSync(at('a copy.txt'), 'changed')
  assert.equal(read('a.txt'), 'one\ntwo\n')
  put('locked/x'); chmodSync(at('locked/x'), 0)
  await assert.rejects(copy('locked', 'locked2'), { code: 'path_unavailable' })
  chmodSync(at('locked/x'), 0o644)
  assert.deepEqual([existsSync(at('locked2')), drafts(root)], [false, []])
})

test('a folder is not put inside itself, and a missing source is said to be missing', async t => {
  const { at, copy, move, put, remove } = await opened(t)
  put('dir/x')
  for (const attempt of [() => move('dir', 'dir/in'), () => copy('dir', 'dir/in/deep')]) await assert.rejects(attempt, { code: 'invalid_argument', message: /inside itself/ })
  assert.deepEqual(readdirSync(at('dir')), ['x'])
  for (const attempt of [() => move('gone', 'new/there'), () => copy('gone', 'there'), () => remove('gone')]) await assert.rejects(attempt, { code: 'path_not_found', message: /ENOENT.*gone/ })
  assert.equal(existsSync(at('new')), false)
})

test('deleting puts it into the Trash; a folder only when the page says so, a link never what it leads to', async t => {
  const { at, bin, place, put, remove } = await opened(t)
  put('dir/x'); place.write(path.join(place.dir, 'outside/f'), 'safe'); symlinkSync(path.join(place.dir, 'outside'), at('out'))
  await assert.rejects(remove('dir'), { code: 'is_a_directory' })
  assert.deepEqual(await remove('dir', true), { ok: true })
  await remove('a.txt'); await remove('out')
  assert.deepEqual(bin.names(), ['a.txt', 'dir', 'out'])
  assert.equal(lstatSync(path.join(bin.dir, 'out')).isSymbolicLink(), true)
  assert.deepEqual(readdirSync(path.join(place.dir, 'outside')), ['f'])
})

test('what the Trash does not take stays, and the page hears why', async t => {
  const { read, remove } = await opened(t, { trash: async files => files.map(file => ({ file, reason: 'The volume has no Trash.' })) })
  await assert.rejects(remove('a.txt'), { code: 'trash_failed', message: 'a.txt could not be moved to the Trash: The volume has no Trash.' })
  assert.equal(read('a.txt'), 'one\ntwo\n')
})

test('no way out of the worktree and none into .git; a request for another computer is refused', async t => {
  const { at, copy, move, page, place, read, remove, worktree } = await opened(t)
  const outside = path.join(place.dir, 'outside'), config = read('.git/config')
  place.write(path.join(outside, 'f.txt'), 'safe')
  symlinkSync(outside, at('out')); symlinkSync('.git', at('g'))
  for (const bad of ['../x', '.git', '.git/config', '.GIT/hooks', 'out/f.txt', 'out/new', 'g/config', '', 'a//b', './a', 'n\0']) {
    for (const attempt of [() => move(bad, 'new'), () => move('a.txt', bad), () => copy(bad, 'new'), () => copy('a.txt', bad), () => remove(bad, true)]) {
      await assert.rejects(attempt, error => /invalid_relative_path|outside_worktree|git_folder|path_not_found/.test(error.code), JSON.stringify(bad) + attempt)
    }
  }
  assert.deepEqual([readdirSync(outside), read('.git/config'), read('a.txt'), existsSync(at('new'))], [['f.txt'], config, 'one\ntwo\n', false])
  for (const more of [{}, { expectedExecutionHostId: 'ssh:x' }]) {
    await assert.rejects(page.ask('files.delete', { ...more, worktree, relativePath: 'a.txt' }), { code: 'host_changed' })
  }
})

test('the Trash command: full paths only, its reason, and no command at all', async t => {
  const place = scratch(t), tool = path.join(place.dir, 'trash'), a = path.join(place.dir, 'a b'), b = path.join(place.dir, 'b')
  place.write(a, ''); place.write(b, '')
  place.write(tool, `#!/bin/sh
rm "$1"
echo "2026 trash[1:2] # Error attempting to move $2 to the trash folder, Error Domain=NSCocoaErrorDomain Code=513 \\"You do not have permission.\\" UserInfo={}" >&2
exit 1
`)
  chmodSync(tool, 0o755)
  assert.deepEqual(await createTrash({ bin: tool })([a, b]), [{ file: b, reason: 'You do not have permission.' }])
  await assert.rejects(createTrash({ bin: tool + '-none' })([b]), { code: 'trash_unavailable' })
  assert.equal(existsSync(b), true)
})
