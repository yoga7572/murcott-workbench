// Saving and creating files from the page.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, lstatSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { SAVE_PREFIX, textSignature } from '../core/repo/write.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

// What the page puts on every change: which computer the workspace was on when it was opened.
const here = { expectedExecutionHostId: 'local' }
async function opened(t) {
  const place = scratch(t), root = place.repository('shop'), page = projects(t, place)
  const { id } = (await page.ask('repo.add', { path: root })).repo
  const worktree = `id:${id}::${root}`, at = name => path.join(root, name)
  return { page, place, root, worktree, at, read: name => readFileSync(at(name), 'utf8'),
    write: (relativePath, content) => page.ask('files.write', { ...here, worktree, relativePath, content }),
    save: (relativePath, content, seen, more) => page.ask('files.writeIfUnchanged',
      { ...here, worktree, relativePath, content, diskPrecondition: { expectedSignature: textSignature(seen), ...more } }),
    file: relativePath => page.ask('files.createFile', { ...here, worktree, relativePath }),
    folder: relativePath => page.ask('files.createDir', { ...here, worktree, relativePath }) }
}
const drafts = dir => readdirSync(dir, { recursive: true }).filter(name => path.basename(name).startsWith(SAVE_PREFIX))

test('the signature is the one the page computes', () => {
  // From getDiskBaselineSignature in desktop/src/shared/file-write/disk-baseline-signature.ts.
  assert.equal(textSignature(''), '811c9dc5-50c5d1f-0')
  assert.equal(textSignature('新 a\n'), '40425e1a-5a36d108-4')
})

test('a save over what was read: text, mode and neighbours are right, and it is one step on disk', async t => {
  const { at, read, root, save, write } = await opened(t)
  chmodSync(at('a.txt'), 0o755)
  const before = statSync(at('a.txt'))
  assert.deepEqual(await save('a.txt', 'one\n二😀\n', 'one\ntwo\n'), { ok: true })
  assert.equal(read('a.txt'), 'one\n二😀\n')
  assert.equal(statSync(at('a.txt')).mode, before.mode)
  // A new file under the old name: a reader that has the old one open still reads the old text.
  assert.notEqual(statSync(at('a.txt')).ino, before.ino)
  assert.deepEqual(await write('a.txt', ''), { ok: true })
  assert.equal(read('a.txt'), '')
  assert.deepEqual(await write('new.txt', 'n'), { ok: true })
  assert.equal(read('new.txt'), 'n')
  assert.deepEqual(drafts(root), [])
})

test('a file changed since it was read is not overwritten', async t => {
  const { at, read, save } = await opened(t)
  writeFileSync(at('a.txt'), 'someone else\n')
  assert.deepEqual(await save('a.txt', 'mine\n', 'one\ntwo\n'), { ok: false, diskConflict: 'changed' })
  writeFileSync(at('a.txt'), 'one\ntwO\n')
  assert.deepEqual(await save('a.txt', 'mine\n', 'one\ntwo\n'), { ok: false, diskConflict: 'changed' })
  assert.equal(read('a.txt'), 'one\ntwO\n')
  const { mtimeMs } = statSync(at('a.txt'))
  assert.deepEqual(await save('a.txt', 'one\ntwO\n', 'whatever'), { ok: true, unchanged: true })
  assert.equal(statSync(at('a.txt')).mtimeMs, mtimeMs)
})

test('two saves at once: one is written, the other hears of it', async t => {
  const { read, save } = await opened(t)
  const answers = await Promise.all([save('a.txt', 'first\n', 'one\ntwo\n'), save('a.txt', 'second\n', 'one\ntwo\n')])
  // Which of them comes first is not promised.
  const won = answers.findIndex(answer => answer.ok)
  assert.deepEqual([answers[won], answers[1 - won]], [{ ok: true }, { ok: false, diskConflict: 'changed' }])
  assert.equal(read('a.txt'), ['first\n', 'second\n'][won])
})

test('a missing file, and bytes that are not text', async t => {
  const { at, read, save } = await opened(t)
  assert.deepEqual(await save('gone.txt', 'x', ''), { ok: false, diskConflict: 'missing' })
  assert.deepEqual(await save('gone.sh', 'x', '', { allowMissing: true, createMode: 0o700 }), { ok: true })
  assert.deepEqual([read('gone.sh'), statSync(at('gone.sh')).mode & 0o777], ['x', 0o700])
  writeFileSync(at('latin.txt'), Buffer.from([0x63, 0xe9, 0x0a]))
  assert.deepEqual(await save('latin.txt', 'new', 'c\ufffd\n', { requireLosslessUtf8: true }), { ok: false, diskConflict: 'not-utf8' })
  assert.equal(readFileSync(at('latin.txt')).length, 3)
  await assert.rejects(save('a.txt', undefined, 'x'), { code: 'invalid_argument' })
  await assert.rejects(save('a.txt', 'x', 'one\ntwo\n', { createMode: 0o4777 }), { code: 'invalid_argument' })
  assert.equal(read('a.txt'), 'one\ntwo\n')
})

test('no way out of the worktree and none into .git', async t => {
  const { at, file, folder, page, place, read, save, worktree, write } = await opened(t)
  const outside = path.join(place.dir, 'outside'), config = read('.git/config')
  place.write(path.join(outside, 'f.txt'), 'safe')
  symlinkSync(outside, at('out'))
  symlinkSync(path.join(outside, 'f.txt'), at('out.txt'))
  symlinkSync(path.join(outside, 'not-yet.txt'), at('dangling.txt'))
  symlinkSync(at('.git'), at('g'))
  symlinkSync('.git/config', at('c'))
  const bad = ['../x.txt', path.join(outside, 'x.txt'), 'a/../../x', './a.txt', 'a//b', '', 'n\0ul', 'out/x.txt', 'out/f.txt', 'out.txt', 'dangling.txt',
    '.git/config', '.GIT/hooks/pre-commit', '.git', 'sub/.git/config', 'sub/.GIT/config', 'g/x', 'g/config', 'c']
  for (const name of bad) {
    for (const attempt of [() => write(name, 'evil'), () => save(name, 'evil', '', { allowMissing: true }), () => file(name), () => folder(name)]) {
      await assert.rejects(attempt, error => /invalid_relative_path|outside_worktree|git_folder|path_not_found|path_exists/.test(error.code), JSON.stringify(name) + attempt)
    }
  }
  assert.deepEqual(readdirSync(outside), ['f.txt'])
  assert.equal(readFileSync(path.join(outside, 'f.txt'), 'utf8'), 'safe')
  assert.equal(read('.git/config'), config)
  assert.equal(existsSync(at('.git/x')), false)
  await assert.rejects(page.ask('files.write', { worktree: worktree + 'x', relativePath: 'a', content: '' }), { code: 'selector_not_found' })
})

test('a link inside the worktree stays a link and its file is saved; read-only files and folders are refused', async t => {
  const { at, read, root, save, write } = await opened(t)
  symlinkSync('a.txt', at('link.txt'))
  assert.deepEqual(await save('link.txt', 'new\n', 'one\ntwo\n'), { ok: true })
  assert.equal(lstatSync(at('link.txt')).isSymbolicLink(), true)
  assert.equal(read('a.txt'), 'new\n')
  chmodSync(at('a.txt'), 0o444)
  await assert.rejects(write('a.txt', 'x'), { code: 'path_unavailable', message: /Permission denied/ })
  assert.equal(read('a.txt'), 'new\n')
  await assert.rejects(write('no/such/folder.txt', 'x'), { code: 'path_not_found' })
  await write('-rf.txt', 'dash')
  await write('two\nlines.txt', 'odd')
  assert.deepEqual([read('-rf.txt'), read('two\nlines.txt')], ['dash', 'odd'])
  assert.deepEqual(drafts(root), [])
})

test('new files and folders, with the folders above them; a taken name is refused', async t => {
  const { at, file, folder, read, write } = await opened(t)
  assert.deepEqual(await file('deep/er/new.txt'), { ok: true })
  assert.equal(read('deep/er/new.txt'), '')
  assert.deepEqual(await folder('deep/dir'), { ok: true })
  assert.ok(statSync(at('deep/dir')).isDirectory())
  await file('n.ipynb')
  assert.equal(JSON.parse(read('n.ipynb')).cells[0].id, 'cell-1')
  for (const attempt of [() => file('a.txt'), () => folder('a.txt'), () => folder('deep'), () => file('deep')]) {
    await assert.rejects(attempt, { code: 'path_exists', message: /already exists in this location$/ })
  }
  assert.equal(read('a.txt'), 'one\ntwo\n')
  await assert.rejects(file('a.txt/x'), { code: 'not_a_directory' })
  await assert.rejects(write('deep', 'x'), { code: 'not_a_file' })
})

test('an open page hears of the saved file, not of the draft beside it', async t => {
  const { page, worktree, write } = await opened(t)
  const watching = page.stream('files.watch', { worktree })
  await watching
  await new Promise(resolve => setTimeout(resolve, 300))
  await write('a.txt', 'saved\n')
  const paths = () => page.got.flatMap(answer => answer.result?.events ?? []).map(event => path.basename(event.absolutePath))
  for (let tries = 0; tries < 50 && !paths().includes('a.txt'); tries++) await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(paths().includes('a.txt'))
  assert.deepEqual(paths().filter(name => name.startsWith(SAVE_PREFIX)), [])
})

test('a change meant for another computer, or for none in particular, changes nothing', async t => {
  const { page, read, root, worktree } = await opened(t), before = readdirSync(root)
  const requests = [['files.write', { relativePath: 'a.txt', content: 'x' }], ['files.createFile', { relativePath: 'n' }], ['files.createDir', { relativePath: 'd' }],
    ['files.writeIfUnchanged', { relativePath: 'a.txt', content: 'x', diskPrecondition: { expectedSignature: textSignature('one\ntwo\n') } }]]
  for (const [method, params] of requests) {
    for (const [meant, words] of [[{}, /does not say which computer/], [{ expectedExecutionHostId: 'ssh:box' }, /^Workspace host changed; refresh and try again$/],
      [{ ...here, expectedSshTargetId: 'box' }, /^SSH connection changed/], [{ ...here, expectedSshConnectionGeneration: 1 }, /^SSH connection changed/]]) {
      await assert.rejects(page.ask(method, { worktree, ...params, ...meant }), error => error.code === 'host_changed' && words.test(error.message), method)
    }
  }
  assert.equal(read('a.txt'), 'one\ntwo\n')
  assert.deepEqual(readdirSync(root), before)
})

test('a name that leaves the workspace is refused in a sentence', async t => {
  const { file } = await opened(t)
  await assert.rejects(file('../x'), { code: 'invalid_relative_path', message: /^The path has to stay inside this workspace/ })
})
