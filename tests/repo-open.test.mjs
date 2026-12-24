// Opening any kind of file: pictures, other binaries, long texts read in pieces. Never outside the worktree.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { ANSWER_LIMIT, CHUNK_LIMIT, READ_LIMIT } from '../core/repo/files.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t) {
  const place = scratch(t), root = place.repository('app'), page = projects(t, place)
  const { repo } = await page.ask('repo.add', { path: root })
  const worktree = `id:${repo.id}::${root}`
  return { place, root, page, ask: (method, relativePath, more) => page.ask(method, { worktree, relativePath, ...more }) }
}

test('a picture and a PDF come whole as base64, other binaries only as "binary", text as text', async t => {
  const { root, ask } = await opened(t), bytes = Buffer.from([0x89, 0x50, 0, 1, 2, 255])
  for (const [name, mimeType] of [['logo.PNG', 'image/png'], ['paper.pdf', 'application/pdf'], ['icon.svg', 'image/svg+xml']]) {
    writeFileSync(path.join(root, name), bytes)
    assert.deepEqual(await ask('files.readPreview', name), { content: bytes.toString('base64'), isBinary: true, isImage: true, mimeType })
  }
  writeFileSync(path.join(root, 'data.bin'), bytes)
  assert.deepEqual(await ask('files.readPreview', 'data.bin'), { content: '', isBinary: true })
  assert.deepEqual(await ask('files.readPreview', 'a.txt'), { content: 'one\ntwo\n', isBinary: false })
})

test('a file that would not fit in one answer is refused with the word that makes the page read it in pieces', async t => {
  const { root, page, ask } = await opened(t), tooLarge = { code: 'file_too_large', message: 'file_too_large' }
  const largest = Math.floor((ANSWER_LIMIT - JSON.stringify({ content: '', isBinary: true, isImage: true, mimeType: 'image/png' }).length) / 4) * 3
  writeFileSync(path.join(root, 'fits.png'), Buffer.alloc(largest, 7))
  await ask('files.readPreview', 'fits.png')
  assert.ok(JSON.stringify(page.got.at(-1).result).length <= ANSWER_LIMIT)
  writeFileSync(path.join(root, 'over.png'), Buffer.alloc(largest + 1, 7))
  await assert.rejects(ask('files.readPreview', 'over.png'), tooLarge)
  writeFileSync(path.join(root, 'long.txt'), 'x'.repeat(READ_LIMIT + 1))
  await assert.rejects(ask('files.readPreview', 'long.txt'), tooLarge)
  writeFileSync(path.join(root, 'long.txt'), 'x'.repeat(READ_LIMIT))
  assert.equal((await ask('files.readPreview', 'long.txt')).content.length, READ_LIMIT)
})

test('a long text is put together from its pieces, and its size and times hold them together', async t => {
  const { root, ask } = await opened(t), file = path.join(root, 'long.txt')
  const whole = Buffer.from('行列\n'.repeat(200_000))
  writeFileSync(file, whole)
  const before = await ask('files.stat', 'long.txt'), pieces = []
  assert.deepEqual(before, { size: whole.length, isDirectory: false, mtime: statSync(file).mtimeMs, mode: 0o644, ctime: statSync(file).ctimeMs })
  for (let offset = 0, eof = false; !eof;) {
    const piece = await ask('files.readChunk', 'long.txt', { offset, length: 384 * 1024 })
    const bytes = Buffer.from(piece.contentBase64, 'base64')
    assert.equal(piece.bytesRead, bytes.length)
    assert.deepEqual([piece.size, piece.mtime, piece.ctime], [before.size, before.mtime, before.ctime])
    pieces.push(bytes)
    offset += bytes.length
    eof = piece.eof
  }
  assert.ok(pieces.length > 1 && Buffer.concat(pieces).equals(whole))
  const past = await ask('files.readChunk', 'long.txt', { offset: whole.length + 5, length: 10 })
  assert.deepEqual([past.contentBase64, past.bytesRead, past.eof], ['', 0, true])
  for (const range of [{ offset: 0, length: CHUNK_LIMIT + 1 }, { offset: 0, length: 0 }, { offset: -1, length: 5 }, { offset: 0.5, length: 5 }, { offset: 0 }, {}]) {
    await assert.rejects(ask('files.readChunk', 'long.txt', range), { code: 'invalid_argument' })
  }
})

test('nothing outside the worktree is opened or measured, and a missing file says so in the words the page knows', async t => {
  const { place, root, ask } = await opened(t)
  writeFileSync(path.join(place.dir, 'secret.png'), 'secret')
  symlinkSync('../secret.png', path.join(root, 'link.png'))
  symlinkSync('..', path.join(root, 'up'))
  mkdirSync(path.join(root, 'folder.png'))
  execFileSync('mkfifo', [path.join(root, 'pipe.png')])
  const range = { offset: 0, length: 10 }
  for (const method of ['files.stat', 'files.readChunk', 'files.readPreview']) {
    for (const value of ['../secret.png', '/etc/hosts', 'x/../../secret.png', 'a\0b', 7]) {
      await assert.rejects(ask(method, value, range), { code: 'invalid_relative_path' }, `${method} ${value}`)
    }
    for (const value of ['link.png', 'up/secret.png']) await assert.rejects(ask(method, value, range), { code: 'path_outside_worktree' }, `${method} ${value}`)
    await assert.rejects(ask(method, 'gone.png', range), { code: 'path_not_found', message: /ENOENT/ })
  }
  for (const method of ['files.readChunk', 'files.readPreview']) {
    for (const value of ['folder.png', 'pipe.png']) await assert.rejects(ask(method, value, range), { code: 'not_a_file' }, `${method} ${value}`)
  }
  assert.equal((await ask('files.stat', 'folder.png')).isDirectory, true)
})
