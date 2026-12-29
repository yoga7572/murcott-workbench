import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import test from 'node:test'
import { textSignature } from '../core/repo/write.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

const here = { expectedExecutionHostId: 'local' }, ok = { ok: true }
const original = 'one\ntwo\n', expected = { expectedSignature: textSignature(original) }
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const b64 = bytes => Buffer.from(bytes).toString('base64')
const changed = { ok: false, diskConflict: 'changed' }, missing = { ok: false, diskConflict: 'missing' }
const unknown = { code: 'staged_save_unknown' }, limit = { code: 'staged_save_limit' }, invalid = { code: 'invalid_argument' }

async function opened(t, staged) {
  const place = scratch(t), root = place.repository('shop'), page = projects(t, place, { limits: { staged } })
  const { id } = (await page.ask('repo.add', { path: root })).repo
  const worktree = 'id:' + id + '::' + root, at = name => path.join(root, name)
  const params = { worktree, ...here }
  const ask = (method, p) => page.ask('files.' + method, p)
  const begin = async (relativePath, totalBytes) => (await ask('saveBegin', { ...params, relativePath, totalBytes })).saveId
  const chunk = (saveId, offset, bytes) => ask('saveChunk', { saveId, offset, contentBase64: b64(bytes) })
  const commit = (saveId, diskPrecondition) => ask('saveCommit', { saveId, diskPrecondition })
  const abort = saveId => ask('saveAbort', { saveId })
  const upload = (relativePath, bytes, append = false) => ask('writeBase64Chunk', { ...params, relativePath, contentBase64: b64(bytes), append })
  const replace = (tempRelativePath, finalRelativePath, bytesPrecondition = {}) =>
    ask('replaceWithUpload', { ...params, tempRelativePath, finalRelativePath, bytesPrecondition })
  const stage = async (name, bytes) => { const id = await begin(name, Buffer.byteLength(bytes)); await chunk(id, 0, bytes); return id }
  return { place, root, page, params, at, ask, begin, chunk, commit, abort, upload, replace, stage,
    list: () => readdirSync(root, { recursive: true }).sort(), read: name => readFileSync(at(name)) }
}

test('all seven methods answer real calls and subscriptions', async t => {
  const { page, params } = await opened(t)
  for (const stream of [false, true]) {
    const ask = async (name, p) => {
      if (!stream) return page.ask('files.' + name, p)
      const answer = (await page.stream('files.' + name, p))[0]
      assert.equal(answer.ok, true, JSON.stringify(answer))
      return answer.result
    }
    const { saveId } = await ask('saveBegin', { ...params, relativePath: 'new', totalBytes: 1 })
    assert.match(saveId, /^[\da-f-]{36}$/)
    assert.deepEqual(await ask('saveChunk', { saveId, offset: 0, contentBase64: 'eA==' }), ok)
    assert.deepEqual(await ask('saveCommit', { saveId }), ok)
    assert.deepEqual(await ask('saveAbort', { saveId }), ok)
    assert.deepEqual(await ask('writeBase64Chunk', { ...params, relativePath: '.murcott-save-x', contentBase64: '' }), ok)
    assert.deepEqual(await ask('replaceWithUpload', { ...params, tempRelativePath: '.murcott-save-x', finalRelativePath: 'empty', bytesPrecondition: {} }), ok)
    assert.deepEqual(await ask('pathsExist', { worktree: params.worktree, relativePaths: ['new', 'empty'] }), [{ exists: true }, { exists: true }])
  }
})

test('a large text file keeps every byte across chunk boundaries and keeps its mode', async t => {
  const f = await opened(t), bytes = Buffer.from('😀é新'.repeat(100000))
  chmodSync(f.at('a.txt'), 0o751)
  const id = await f.begin('a.txt', bytes.length)
  for (let start = 0; start < bytes.length; start += 384 * 1024 + 1)
    assert.deepEqual(await f.chunk(id, start, bytes.subarray(start, start + 384 * 1024 + 1)), ok)
  assert.deepEqual(await f.commit(id, expected), ok)
  assert.deepEqual(f.read('a.txt'), bytes)
  assert.equal(statSync(f.at('a.txt')).mode & 0o777, 0o751)
})

test('text and binary saves refuse changes or missing files and can recreate them', async t => {
  const f = await opened(t), temp = '.murcott-save-upload', binary = Buffer.from([0, 255, 1])
  const id = await f.stage('a.txt', 'mine')
  await f.upload(temp, binary)
  writeFileSync(f.at('a.txt'), 'outside')
  assert.deepEqual(await f.commit(id, expected), changed)
  assert.deepEqual(await f.replace(temp, 'a.txt', { expectedSha256: sha(original) }), changed)
  assert.equal(f.read('a.txt').toString(), 'outside')
  await assert.rejects(f.commit(id), unknown)
  await assert.rejects(f.replace(temp, 'a.txt'), unknown)
  rmSync(f.at('a.txt'))
  assert.deepEqual(await f.commit(await f.stage('a.txt', 'mine'), expected), missing)
  assert.deepEqual(await f.commit(await f.stage('a.txt', 'mine'), { ...expected, allowMissing: true, createMode: 0o700 }), ok)
  assert.equal(statSync(f.at('a.txt')).mode & 0o777, 0o700)
  rmSync(f.at('a.txt'))
  await f.upload(temp, binary)
  assert.deepEqual(await f.replace(temp, 'a.txt', { expectedSha256: sha(original) }), missing)
  await f.upload(temp, binary)
  assert.deepEqual(await f.replace(temp, 'a.txt', { expectedSha256: sha(original), allowMissing: true }), ok)
  assert.deepEqual(f.read('a.txt'), binary)
  symlinkSync('a.txt', f.at('link'))
  chmodSync(f.at('a.txt'), 0o751)
  await f.upload(temp, Buffer.from([0, 254]))
  await f.upload(temp, Buffer.from([255, 8]), true)
  assert.deepEqual(await f.replace(temp, 'link', { expectedSha256: sha(binary) }), ok)
  assert.deepEqual(f.read('a.txt'), Buffer.from([0, 254, 255, 8]))
  assert.ok(lstatSync(f.at('link')).isSymbolicLink())
  assert.equal(statSync(f.at('a.txt')).mode & 0o777, 0o751)
})

test('aborts, idle saves, incomplete files and a closed host leave nothing on disk', async t => {
  const f = await opened(t, { idleMs: 1000 }), before = f.list()
  const pending = async () => { const id = await f.begin('new', 4); await f.chunk(id, 0, 'a'); return id }
  const assertGone = async id => { await assert.rejects(f.chunk(id, 1, 'b'), unknown); await assert.rejects(f.commit(id), unknown); assert.deepEqual(f.list(), before) }
  let id = await pending()
  assert.deepEqual(await f.abort(id), ok); await assertGone(id)
  id = await pending()
  await assert.rejects(f.commit(id), { code: 'staged_save_incomplete' }); await assertGone(id)
  // Abort is idempotent; wait for capacity to recover without refreshing the idle timer.
  id = await pending()
  const temp = '.murcott-save-idle'
  await f.upload(temp, 'a'); await f.upload(temp, 'b', true)
  assert.deepEqual(f.list(), before)
  const deadline = Date.now() + 15000
  while ((await f.page.raw('files.saveChunk', { saveId: id, offset: 99, contentBase64: '' })).error?.code !== unknown.code) {
    assert.ok(Date.now() < deadline, 'the save did not expire'); await wait(25)
  }
  await assertGone(id)
  for (;;) {
    const result = await f.page.raw('files.writeBase64Chunk', { ...f.params, relativePath: temp, contentBase64: '', append: false })
    if (result.ok) { assert.deepEqual(result.result, ok); break }
    assert.equal(result.error.code, limit.code)
    assert.ok(Date.now() < deadline, 'the upload did not expire'); await wait(25)
  }
  assert.deepEqual(f.list(), before)
  await pending(); await f.page.close()
  assert.deepEqual(f.list(), before)
})

test('simultaneous text and binary commits each have one complete winner', async t => {
  const f = await opened(t), values = [Buffer.from('first'), Buffer.from('second')]
  const ids = await Promise.all(values.map(value => f.stage('a.txt', value)))
  const check = results => {
    const winner = results.findIndex(row => row.ok)
    assert.deepEqual([results[winner], results[1 - winner]], [ok, changed])
    assert.deepEqual(f.read('a.txt'), values[winner])
  }
  check(await Promise.all(ids.map(id => f.commit(id, expected))))
  writeFileSync(f.at('a.txt'), original)
  const temps = ['.murcott-save-one', '.murcott-save-two']
  await Promise.all(temps.map((name, index) => f.upload(name, values[index])))
  check(await Promise.all(temps.map(name => f.replace(name, 'a.txt', { expectedSha256: sha(original) }))))
})

test('the limits are shared and rejected chunks never create a file', async t => {
  const f = await opened(t), before = f.list(), ids = []
  ids.push(await f.begin('new', 50 * 1024 * 1024))
  await assert.rejects(f.begin('new', 50 * 1024 * 1024 + 1), limit)
  for (let i = 1; i < 7; i++) ids.push(await f.begin('new', 1))
  await f.upload('.murcott-save-eight', '')
  await assert.rejects(f.begin('new', 1), limit)
  await f.abort(ids[0]); await f.begin('new', 1)
  assert.deepEqual(f.list(), before)
  const small = await opened(t, { maxBytesPerSave: 3 }), prior = small.list()
  await small.upload('.murcott-save-small', 'ab')
  await assert.rejects(small.upload('.murcott-save-small', 'cd', true), limit)
  assert.deepEqual(small.list(), prior)
  await small.upload('.murcott-save-small', 'c', true)
  await small.replace('.murcott-save-small', 'new')
  assert.equal(small.read('new').toString(), 'abc')
  await assert.rejects(small.upload('.murcott-save-unknown', 'x', true), unknown)
  await small.upload('.murcott-save-duplicate', 'a')
  await assert.rejects(small.ask('writeBase64Chunk', { ...small.params, relativePath: '.murcott-save-duplicate', contentBase64: '!', append: true }), invalid)
  await assert.rejects(small.upload('.murcott-save-duplicate', 'b'), limit)
  await assert.rejects(small.replace('.murcott-save-duplicate', 'new', { expectedSha256: 'wrong' }), invalid)
  await assert.rejects(small.replace('.murcott-save-duplicate', 'new'), unknown)
})

test('bad offsets and malformed base64 leave a valid text save resumable', async t => {
  const f = await opened(t), id = await f.begin('new', 3)
  await f.chunk(id, 0, 'a')
  for (const [offset, bytes] of [[0, 'a'], [2, 'b'], [1, 'bcd']])
    await assert.rejects(f.chunk(id, offset, bytes), { code: 'staged_save_out_of_order' })
  for (const contentBase64 of ['a', 'a===', 'a!b=', 'a b', null])
    await assert.rejects(f.ask('saveChunk', { saveId: id, offset: 1, contentBase64 }), invalid)
  await f.chunk(id, 1, 'bc'); assert.deepEqual(await f.commit(id), ok)
  assert.equal(f.read('new').toString(), 'abc')
})

test('bad paths stay outside every write route, even after a folder is relinked', async t => {
  const f = await opened(t), outside = path.join(f.place.dir, 'outside'), config = f.read('.git/config')
  f.place.write(path.join(outside, 'f.txt'), 'safe')
  symlinkSync(outside, f.at('out')); symlinkSync(path.join(outside, 'f.txt'), f.at('out.txt'))
  symlinkSync(path.join(outside, 'not-yet.txt'), f.at('dangling.txt'))
  symlinkSync(f.at('.git'), f.at('g')); symlinkSync('.git/config', f.at('c'))
  const bad = ['../x.txt', path.join(outside, 'x.txt'), 'a/../../x', './a.txt', 'a//b', '', 'n\0ul', 'out/x.txt', 'out/f.txt', 'out.txt', 'dangling.txt',
    '.git/config', '.GIT/hooks/pre-commit', '.git', 'sub/.git/config', 'sub/.GIT/config', 'g/x', 'g/config', 'c']
  const refused = error => /invalid_relative_path|outside_worktree|git_folder|path_not_found|invalid_argument/.test(error.code)
  for (const name of bad) {
    await assert.rejects(f.begin(name, 1), refused)
    await assert.rejects(f.upload(name, 'x'), refused)
    await assert.rejects(f.replace(name, 'new'), refused)
    await f.upload('.murcott-save-valid', 'x')
    await assert.rejects(f.replace('.murcott-save-valid', name), refused)
  }
  symlinkSync(path.join(outside, 'f.txt'), f.at('.murcott-save-link'))
  for (const name of ['out/.murcott-save-x', '.git/.murcott-save-x', 'g/.murcott-save-x', '.murcott-save-link'])
    await assert.rejects(f.upload(name, 'x'), refused)
  mkdirSync(f.at('folder'))
  const id = await f.stage('folder/x', 'x')
  rmSync(f.at('folder'), { recursive: true }); symlinkSync(outside, f.at('folder'))
  await assert.rejects(f.commit(id), { code: 'path_outside_worktree' })
  assert.deepEqual(readdirSync(outside), ['f.txt'])
  assert.equal(readFileSync(path.join(outside, 'f.txt'), 'utf8'), 'safe')
  assert.deepEqual(f.read('.git/config'), config)
})

test('every new write with a host field refuses missing or different ownership', async t => {
  const f = await opened(t), before = f.list()
  for (const [method, p] of [['saveBegin', { relativePath: 'new', totalBytes: 0 }],
    ['writeBase64Chunk', { relativePath: '.murcott-save-x', contentBase64: '' }],
    ['replaceWithUpload', { tempRelativePath: '.murcott-save-x', finalRelativePath: 'new', bytesPrecondition: {} }]]) {
    for (const host of [{}, { expectedExecutionHostId: 'ssh:box' }, { ...here, expectedSshTargetId: 'box' }, { ...here, expectedSshConnectionGeneration: 1 }])
      await assert.rejects(f.ask(method, { worktree: f.params.worktree, ...p, ...host }), { code: 'host_changed' })
  }
  assert.deepEqual(f.list(), before)
})

test('a path batch preserves order and errors without failing its other rows', async t => {
  const f = await opened(t), outside = path.join(f.place.dir, 'outside')
  f.place.write(path.join(outside, 'f'), 'safe')
  symlinkSync(outside, f.at('out')); mkdirSync(f.at('folder'))
  symlinkSync(path.join(outside, 'missing'), f.at('dangling'))
  symlinkSync('out/missing', f.at('chain'))
  symlinkSync('folder/missing', f.at('inside-dangling'))
  const rows = await f.ask('pathsExist', { ...f.params, relativePaths: ['a.txt', 'missing', 'folder', '../x', outside, 'out/f', '.git/config', 'out/missing', 'dangling', 'chain', 'inside-dangling'] })
  assert.deepEqual(rows.slice(0, 3), [{ exists: true }, { exists: false }, { exists: true }])
  for (const i of [3, 4, 5, 7, 8, 9]) assert.match(rows[i].error, /inside this workspace|outside allowed directories/)
  assert.deepEqual(rows[6], { exists: true }); assert.deepEqual(rows[10], { exists: false }); assert.equal(rows.length, 11)
  for (const relativePaths of [Array(129).fill('a.txt'), ['a.txt', 7], null])
    await assert.rejects(f.ask('pathsExist', { ...f.params, relativePaths }), invalid)
})

test('the seven methods still unimplemented keep their old answers', async t => {
  const f = await opened(t)
  for (const [name, words] of [['writeBase64', 'save a file'], ['uploadBegin', 'copy files into the workspace'],
    ['uploadCommit', 'copy files into the workspace'], ['commitUpload', 'copy files into the workspace'],
    ['writeTerminalArtifact', 'save a file outside the workspace']])
    await assert.rejects(f.ask(name, {}), { code: 'not_built', message: 'Murcott cannot do this yet: ' + words })
  assert.deepEqual(await f.ask('formatText', {}), { kind: 'skipped' })
  await assert.rejects(f.ask('hostPathsExist', {}), { code: 'method_not_found', message: 'Unknown method' })
})
