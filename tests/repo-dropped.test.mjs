// Files dragged in from Finder: copied into the workspace, or kept where a CLI can still read them later.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { importDropped, keepDropped } from '../core/repo/dropped.mjs'
import { SAVE_PREFIX } from '../core/repo/write.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

function place(t) {
  const dir = scratch(t), root = dir.repository('shop'), from = path.join(path.dirname(root), 'from')
  mkdirSync(path.join(from, 'folder/deep'), { recursive: true })
  writeFileSync(path.join(from, 'pic one.png'), 'png')
  writeFileSync(path.join(from, 'folder/deep/d.txt'), 'deep')
  mkdirSync(path.join(root, 'src'))
  const drop = (relativePath, ...names) => importDropped(root, { relativePath, paths: names.map(n => path.isAbsolute(n) ? n : path.join(from, n)) })
  return { dir, root, from, drop, drafts: () => readdirSync(root, { recursive: true }).filter(n => path.basename(n).startsWith(SAVE_PREFIX)) }
}

test('a file and a folder land where they were let go, and the originals stay', async t => {
  const { root, from, drop, drafts } = place(t)
  const { results } = await drop('src', 'pic one.png', 'folder')
  assert.deepEqual(results.map(({ sourcePath, ...r }) => r), [
    { status: 'imported', destPath: path.join(root, 'src/pic one.png'), kind: 'file', renamed: false },
    { status: 'imported', destPath: path.join(root, 'src/folder'), kind: 'directory', renamed: false }])
  assert.equal(readFileSync(path.join(root, 'src/folder/deep/d.txt'), 'utf8'), 'deep')
  assert.ok(existsSync(path.join(from, 'pic one.png')) && existsSync(path.join(from, 'folder/deep/d.txt')))
  assert.deepEqual(drafts(), [])
})

test('nothing that is there is replaced', async t => {
  const { root, drop } = place(t)
  writeFileSync(path.join(root, 'pic one.png'), 'mine')
  mkdirSync(path.join(root, 'folder'))
  const names = async () => (await drop('', 'pic one.png', 'folder')).results.map(r => [path.basename(r.destPath), r.renamed])
  assert.deepEqual(await names(), [['pic one copy.png', true], ['folder copy', true]])
  assert.deepEqual(await names(), [['pic one copy 2.png', true], ['folder copy 2', true]])
  assert.equal(readFileSync(path.join(root, 'pic one.png'), 'utf8'), 'mine')
  assert.deepEqual(readdirSync(path.join(root, 'folder')), [])
  const both = await Promise.all([drop('src', 'pic one.png'), drop('src', 'pic one.png')])
  assert.deepEqual(both.map(b => path.basename(b.results[0].destPath)).sort(), ['pic one copy.png', 'pic one.png'])
})

test('one that cannot be copied does not stop the others, and leaves nothing half done', async t => {
  const { root, from, drop, drafts } = place(t)
  symlinkSync('/etc/hosts', path.join(from, 'link'))
  symlinkSync('/etc/hosts', path.join(from, 'folder/inner-link'))
  mkdirSync(path.join(from, 'shut'))
  writeFileSync(path.join(from, 'shut/secret'), 'x')
  chmodSync(path.join(from, 'shut/secret'), 0)
  const { results } = await drop('src', 'link', 'gone.txt', 'shut', root, 'folder')
  assert.deepEqual(results.map(r => [r.status, r.status === 'skipped' ? r.reason : null]),
    [['skipped', 'symlink'], ['skipped', 'missing'], ['skipped', 'permission-denied'], ['failed', null], ['imported', null]])
  assert.deepEqual(readdirSync(path.join(root, 'src/folder')), ['deep'], 'a link inside a folder is left out')
  assert.deepEqual(readdirSync(path.join(root, 'src')), ['folder'])
  assert.deepEqual(drafts(), [])
})

test('it stays inside the workspace and out of .git', async t => {
  const { root, drop } = place(t)
  symlinkSync('/tmp', path.join(root, 'away'))
  for (const [to, code] of [['../x', 'invalid_relative_path'], ['away', 'path_outside_worktree'], ['.git', 'git_folder']])
    await assert.rejects(drop(to, 'pic one.png'), { code })
  for (const paths of [undefined, [], ['relative.txt'], ['/a\0b']])
    await assert.rejects(importDropped(root, { relativePath: '', paths }), { code: 'invalid_argument' })
})

test('what macOS made only for the drag is kept, the rest is named where it is', async t => {
  const { dir, from } = place(t), tmp = path.join(path.dirname(from), 'tmp'), keep = path.join(path.dirname(from), 'keep')
  mkdirSync(tmp)
  const shot = path.join(tmp, 'Screenshot 1.png'), own = path.join(from, 'pic one.png')
  writeFileSync(shot, 'shot')
  const { paths, failures } = await keepDropped([own, shot, path.join(tmp, 'gone.png')], keep, { tmp })
  assert.equal(paths[0], own)
  assert.equal(path.basename(paths[1]), 'Screenshot 1.png')
  rmSync(shot)
  assert.equal(readFileSync(paths[1], 'utf8'), 'shot')
  assert.equal(statSync(keep).mode & 0o777, 0o700)
  assert.deepEqual(failures.map(f => f.commonReason), ['missing'])
  utimesSync(path.dirname(paths[1]), 0, 0)
  await keepDropped([own], keep, { tmp })
  assert.deepEqual(readdirSync(keep), [], 'kept for a month')
  assert.ok(dir)
})

test('a host that is not the window of this computer does not know these', async t => {
  const dir = scratch(t), root = dir.repository('shop')
  const away = projects(t, dir)
  const { id } = (await away.ask('repo.add', { path: root })).repo
  await assert.rejects(away.ask('files.importDropped', { expectedExecutionHostId: 'local', worktree: `id:${id}::${root}`, relativePath: '', paths: ['/etc/hosts'] }))
  await assert.rejects(away.ask('files.keepDropped', { paths: ['/etc/hosts'] }))
})
