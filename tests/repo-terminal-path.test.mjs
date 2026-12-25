import assert from 'node:assert/strict'
import { mkdirSync, symlinkSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function open(t, options = {}) {
  const place = scratch(t), root = place.repository('app'), page = projects(t, place, { localWindow: true, ...options })
  page.service.useTerminals(() => {}, null, true)
  const add = async directory => (await page.ask('repo.add', { path: directory })).repo.id + '::' + directory
  const id = await add(root)
  const resolve = (pathText, params = {}) => page.ask('files.resolveTerminalPath', { worktree: 'id:' + id, pathText, ...params })
  return { place, root, page, add, id, resolve }
}

test('a pane uses only its own live foreground directory, then the supplied cwd, then the root', async t => {
  const { root, place, page, resolve, id } = await open(t)
  const src = path.join(root, 'src'), sub = path.join(root, 'sub')
  for (const p of [src, sub]) place.write(path.join(p, 'a.txt'), p)
  const looked = []
  page.service.useTerminals(() => {}, async (key, owner) => {
    looked.push([key, owner])
    return key === 'current' && owner === id ? src : null
  })
  assert.equal((await resolve('a.txt', { terminal: 'current', cwd: sub })).relativePath, 'src/a.txt')
  assert.deepEqual(looked, [['current', id]])
  assert.equal((await resolve('a.txt', { terminal: 'foreign', cwd: sub })).relativePath, 'sub/a.txt')
  assert.equal((await resolve('a.txt')).relativePath, 'a.txt')
})

test('canonical workspace aliases, explicit file URLs and exact file names', async t => {
  const { place, root, resolve, id } = await open(t)
  const name = '中文 space:2', here = path.join(root, name), alias = path.join(place.dir, 'alias')
  place.write(here, 'content')
  symlinkSync(root, alias, 'dir')
  for (const input of [name, path.join(alias, name), pathToFileURL(here).href]) {
    const answer = await resolve(input)
    assert.equal(answer.worktree, id)
    assert.equal(answer.relativePath, name)
    assert.deepEqual(answer.openTarget, { kind: 'worktree-file', provider: 'local', relativePath: name, absolutePath: here })
  }
  const remote = await resolve('file://nonlocal.invalid' + here)
  assert.equal(remote.exists, false)
  assert.equal(remote.openTarget, undefined)
})

test('cross-workspace ownership uses the deepest registered root and not a same-name sibling', async t => {
  const { place, root, add, resolve } = await open(t)
  const nested = place.repository('app/nested'), other = place.repository('other/app')
  const nestedId = await add(nested), otherId = await add(other)
  assert.equal((await resolve(path.join(nested, 'a.txt'), { crossWorkspace: true })).worktree, nestedId)
  assert.equal((await resolve(path.join(other, 'a.txt'), { crossWorkspace: true })).worktree, otherId)
  symlinkSync(other, path.join(root, 'other-link'), 'dir')
  const owned = await resolve('other-link/a.txt', { crossWorkspace: true })
  assert.equal(owned.worktree, otherId)
  assert.equal(owned.relativePath, 'a.txt')
})

test('a registered home alias and absent or nonlocal paths are distinguished', async t => {
  const { place, page, resolve } = await open(t)
  const at = path.join(place.home, 'folder')
  mkdirSync(at)
  place.write(path.join(at, 'space file'), 'contents')
  const { repo } = await page.ask('repo.add', { path: at, kind: 'folder' })
  const homeFile = await resolve('~/folder/space file', { crossWorkspace: true })
  assert.equal(homeFile.worktree, repo.id + '::' + at)
  assert.equal(homeFile.relativePath, 'space file')
  assert.equal((await resolve('not-here')).exists, false)
})

test('outside grants are read-only bounded snapshots, used by all four methods', async t => {
  const { place, page, resolve, id } = await open(t)
  const file = path.join(place.dir, 'outside.txt')
  place.write(file, 'outside')
  const probe = await resolve(file, { existenceOnly: true })
  assert.equal(probe.exists, true)
  assert.equal(probe.openTarget, undefined)
  const { openTarget: g } = await resolve(file)
  assert.equal(g.kind, 'absolute-file')
  assert.equal(g.readOnly, true)
  assert.equal(g.byteLength, 7)
  const p = { worktree: id, absolutePath: file, grantId: g.grantId }
  assert.equal((await page.ask('files.readTerminalArtifact', p)).content, 'outside')
  assert.deepEqual(await page.ask('files.readTerminalArtifactPreview', p), { content: 'outside', isBinary: false })
  assert.equal((await page.ask('files.statTerminalArtifact', p)).size, 7)
  const chunk = await page.ask('files.readTerminalArtifactChunk', { ...p, offset: 1, length: 3 })
  assert.equal(Buffer.from(chunk.contentBase64, 'base64').toString(), 'uts')
  assert.equal(chunk.eof, false)
  assert.equal((await page.raw('files.writeTerminalArtifact', { ...p, content: 'different' })).error.code, 'not_built')
  assert.equal((await page.raw('files.readTerminalArtifact', { ...p, absolutePath: file + '.other' })).error.message, 'terminal_file_grant_mismatch')
  assert.equal((await page.raw('files.readTerminalArtifactChunk', { ...p, length: Number.MAX_SAFE_INTEGER, offset: 0 })).ok, false)
})

test('grant expiry, capacity and host restart fail closed without relying on real time', async t => {
  let now = 100
  const { place, page, resolve, id } = await open(t, { clock: () => now })
  const file = path.join(place.dir, 'external')
  place.write(file, 'one')
  const mint = async () => ({ worktree: id, absolutePath: file, grantId: (await resolve(file)).openTarget.grantId })
  const expired = await mint()
  now += 601000
  assert.equal((await page.raw('files.statTerminalArtifact', expired)).error.message, 'terminal_file_grant_expired')
  const old = await mint()
  for (let i = 0; i < 128; ++i) await mint()
  assert.equal((await page.raw('files.statTerminalArtifact', old)).error.message, 'terminal_file_grant_expired')
  const newer = projects(t, place, { localWindow: true })
  newer.service.useTerminals(() => {}, null, true)
  const repo = (await newer.ask('repo.add', { path: path.join(place.dir, 'app') })).repo
  const other = { ...await mint(), worktree: repo.id + '::' + repo.path }
  assert.equal((await newer.raw('files.readTerminalArtifact', other)).error.message, 'terminal_file_grant_expired')
})

test('replacing a granted file with another file or a symlink invalidates every reader', async t => {
  const { place, page, resolve, id } = await open(t)
  const file = path.join(place.dir, 'external'), keep = file + '.old'
  place.write(file, 'one')
  const grant = (await resolve(file)).openTarget.grantId
  const p = { worktree: id, grantId: grant, absolutePath: file, offset: 0, length: 4 }
  renameSync(file, keep)
  place.write(file, 'two')
  for (const route of ['readTerminalArtifact', 'readTerminalArtifactPreview', 'readTerminalArtifactChunk', 'statTerminalArtifact'])
    assert.equal((await page.raw('files.' + route, p)).error.message, 'terminal_file_grant_stale')
  const replacement = (await resolve(file)).openTarget.grantId
  renameSync(file, file + '.moved')
  symlinkSync(file + '.moved', file)
  assert.equal((await page.raw('files.readTerminalArtifact', { ...p, grantId: replacement })).error.message, 'terminal_file_grant_stale')
})

test('workspace links to an external file never get a writable workspace target', async t => {
  const { place, root, resolve, page, id } = await open(t)
  const file = path.join(place.dir, 'external'), link = path.join(root, 'link')
  writeFileSync(file, 'outside')
  symlinkSync(file, link)
  assert.equal((await resolve('link')).openTarget.readOnly, true)
  assert.equal((await resolve('../external')).openTarget.kind, 'absolute-file')
  assert.equal((await page.raw('files.read', { worktree: id, relativePath: 'link' })).error.code, 'path_outside_worktree')
  const other = projects(t, place)
  const { repo } = await other.ask('repo.add', { path: root })
  assert.equal((await other.ask('files.resolveTerminalPath', { worktree: repo.id + '::' + root, pathText: file, localWindow: true })).exists, false)
})

test('size bounds, binary preview and cross-workspace grant mismatch at the RPC surface', async t => {
  const { place, page, resolve, add, id } = await open(t)
  const file = path.join(place.dir, 'pixel.png')
  const bytes = Buffer.from([137, 80, 78, 71, 0, 13, 10])
  place.write(file, bytes)
  const g = (await resolve(file)).openTarget
  assert.equal(g.binary, true)
  const p = { worktree: id, grantId: g.grantId, absolutePath: file }
  assert.equal((await page.raw('files.readTerminalArtifact', p)).error.message, 'binary_file')
  const preview = await page.ask('files.readTerminalArtifactPreview', p)
  assert.equal(preview.mimeType, 'image/png'); assert.equal(preview.isBinary, true)
  assert.deepEqual(Buffer.from(preview.content, 'base64'), bytes)
  assert.equal((await page.raw('files.readTerminalArtifactPreview', { ...p, maxContentBytes: 1 })).error.message, 'file_too_large')
  const other = await add(place.repository('elsewhere'))
  assert.equal((await page.raw('files.readTerminalArtifact', { ...p, worktree: other })).error.message, 'terminal_file_grant_mismatch')
  const big = path.join(place.dir, 'large')
  place.write(big, Buffer.alloc(8 * 1024 * 1024 + 1))
  assert.equal((await page.raw('files.resolveTerminalPath', { worktree: id, pathText: big })).error.message, 'file_too_large')
})

test('the lookup checks ownership before inspecting the private terminal handle', async () => {
  const { terminalForeground } = await import('../core/repo/terminal-path.mjs')
  const inspected = [], keys = []
  const book = { lookup(key) { keys.push(key); return { worktree: 'owner', handle: 'internal' } } }
  const backend = { async inspect(handle) { inspected.push(handle); return { foreground: { cwd: '/synthetic/folder' } } } }
  const foreground = terminalForeground(book, backend)
  assert.equal(await foreground('pane', 'foreign'), null)
  assert.deepEqual(inspected, [])
  assert.equal(await foreground('pane', 'owner'), '/synthetic/folder')
  assert.deepEqual(keys, ['pane', 'pane']); assert.deepEqual(inspected, ['internal'])
})

test('compound link and parent traversal resolves the actual file, not a lexical namesake', async t => {
  const { id, place, root, resolve } = await open(t)
  const outside = path.join(place.dir, 'another')
  mkdirSync(path.join(outside, 'child'), { recursive: true })
  place.write(path.join(outside, 'a.txt'), 'outside'); symlinkSync(path.join(outside, 'child'), path.join(root, 'jump'), 'dir')
  const result = await resolve('jump/../a.txt')
  assert.equal(result.worktree, id); assert.equal(result.openTarget.kind, 'absolute-file')
  assert.equal(result.openTarget.absolutePath, path.join(outside, 'a.txt')); assert.equal(result.openTarget.readOnly, true)
})

test('a host without the privileged local terminal cannot be upgraded by request fields', async t => {
  const { page, resolve, place, id } = await open(t)
  const file = path.join(place.dir, 'external')
  place.write(file, 'fixture')
  const granted = (await resolve(file)).openTarget
  page.service.useTerminals(null)
  const refusal = await page.raw('files.resolveTerminalPath', { worktree: id, pathText: file, trustedLocalBackend: true })
  assert.equal(refusal.result.exists, false)
  assert.equal(refusal.result.openTarget, undefined)
  const absent = await page.ask('files.resolveTerminalPath', { worktree: id, pathText: file + '.missing', existenceOnly: true })
  assert.deepEqual(refusal.result, absent)
  const read = await page.raw('files.readTerminalArtifact', { worktree: id, absolutePath: file, grantId: granted.grantId })
  assert.equal(read.error.message, 'terminal_file_grant_expired')
})
