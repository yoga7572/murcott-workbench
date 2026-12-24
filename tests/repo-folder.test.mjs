// Workspaces that are a plain folder: the home of a bot or of a room. The one here lies inside a
// repository of somebody else, which must never be taken for the folder's own.
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { globExpression, walkFolder } from '../core/repo/folder.mjs'
import { textSignature } from '../core/repo/write.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

function opened(t, options) {
  const place = scratch(t), outer = place.repository('outer'), root = path.join(outer, 'state/bots/ada')
  mkdirSync(root, { recursive: true })
  const homes = new Map([['h-1', root]])
  const page = projects(t, place, { folderOf: id => homes.get(id) ?? null, ...options })
  const worktree = 'id:folder:h-1'
  return { page, place, outer, root, homes, worktree, put: (name, text) => place.write(path.join(root, name), text),
    ask: (method, params) => page.ask(method, { worktree, ...params }) }
}
const here = { expectedExecutionHostId: 'local' }
const names = result => result.files.map(file => file.relativePath)
const NOT_REPOSITORY = { code: 'not_a_git_repository', message: 'This workspace is a plain folder, not a git repository.' }

test('a folder is read, listed and watched like any workspace', async t => {
  const { ask, page, put, root, worktree } = opened(t)
  put('notes/今天.md', 'one\n'); put('soul.md', 'hello\n'); put('dot.png', Buffer.from('89504e47', 'hex'))
  assert.deepEqual((await ask('files.readDir', { relativePath: '' })).map(entry => entry.name), ['notes', 'dot.png', 'soul.md'])
  assert.deepEqual(await ask('files.read', { relativePath: 'soul.md' }),
    { worktree: 'folder:h-1', relativePath: 'soul.md', content: 'hello\n', truncated: false, byteLength: 6 })
  assert.equal((await ask('files.readPreview', { relativePath: 'dot.png' })).mimeType, 'image/png')
  assert.equal((await ask('files.stat', { relativePath: 'notes' })).isDirectory, true)
  assert.equal((await ask('files.readChunk', { relativePath: 'soul.md', offset: 1, length: 3 })).bytesRead, 3)
  assert.equal((await page.ask('files.read', { worktree: 'folder:h-1', relativePath: 'soul.md' })).content, 'hello\n')

  await page.stream('files.watch', { worktree })
  const { subscriptionId } = page.got.find(answer => answer.result?.type === 'ready').result
  await new Promise(resolve => setTimeout(resolve, 300))
  put('new.md', 'x')
  const seen = () => page.got.flatMap(answer => answer.result?.events ?? []).map(event => event.absolutePath)
  for (let tries = 0; tries < 50 && !seen().includes(root + '/new.md'); tries++) await new Promise(resolve => setTimeout(resolve, 100))
  assert.ok(seen().includes(root + '/new.md'))
  await ask('files.unwatch', { subscriptionId })
  assert.equal(page.service.watching, 0)
})

test('saving and creating keep the same promises as in a worktree', async t => {
  const { ask, put, root } = opened(t)
  put('soul.md', 'old\n')
  const save = (content, seen) => ask('files.writeIfUnchanged', { ...here, relativePath: 'soul.md', content, diskPrecondition: { expectedSignature: textSignature(seen) } })
  assert.deepEqual(await save('new\n', 'old\n'), { ok: true })
  assert.deepEqual(await save('mine\n', 'old\n'), { ok: false, diskConflict: 'changed' })
  assert.deepEqual(await ask('files.write', { ...here, relativePath: 'b.md', content: 'b' }), { ok: true })
  await ask('files.createFile', { ...here, relativePath: 'deep/c.md' })
  await ask('files.createDir', { ...here, relativePath: 'empty' })
  assert.equal(readFileSync(root + '/soul.md', 'utf8'), 'new\n')
  assert.deepEqual(readdirSync(root).sort(), ['b.md', 'deep', 'empty', 'soul.md'])
})

test('no path leads out of the folder', async t => {
  const { ask, outer, place, put, root } = opened(t)
  place.write(path.join(place.dir, 'outside/f.txt'), 'needle\n')
  put('a.md', 'needle\n')
  symlinkSync(path.join(place.dir, 'outside'), root + '/out')
  symlinkSync(path.join(place.dir, 'outside/f.txt'), root + '/out.txt')
  symlinkSync(root, root + '/loop')
  for (const name of ['../ben', outer + '/a.txt', '../../../a.txt', './a.md', 'a//b', '', 'n\0ul', 'out/f.txt', 'out.txt', '.git/config', '.GIT/x']) {
    for (const [method, more] of [['files.read'], ['files.readPreview'], ['files.readChunk', { offset: 0, length: 9 }],
      ['files.write', { content: 'evil' }], ['files.createFile'], ['files.createDir']]) {
      await assert.rejects(ask(method, { ...here, relativePath: name, ...more }),
        error => /invalid_relative_path|outside_worktree|git_folder|path_not_found|path_exists/.test(error.code), method + JSON.stringify(name))
    }
  }
  await assert.rejects(ask('files.readDir', { relativePath: '../..' }), { code: 'invalid_relative_path' })
  await assert.rejects(ask('files.readDir', { relativePath: 'out' }), { code: 'path_outside_worktree' })
  assert.deepEqual(names(await ask('files.search', { query: 'needle' })), ['a.md'])
  assert.deepEqual(await ask('files.listAll'), ['a.md'])
  assert.equal(readFileSync(path.join(place.dir, 'outside/f.txt'), 'utf8'), 'needle\n')
  assert.equal(existsSync(root + '/.git'), false)
})

test('search in a folder: same answers, options and patterns as in a repository', async t => {
  const { ask, put, root } = opened(t)
  put('b.md', 'Cat\r\ncatalog\na.c\nabc\nÉCOLE cat'); put('src/x.ts', 'cat\n'); put('src/deep/y.tsx', 'cat\n'); put('-e.txt', '--help\n')
  put('node_modules/m/i.js', 'cat\n'); put('.git-not/x', ''); put('bin.dat', 'cat\0'); put('.claude/s.json', 'cat\n')
  const search = (query, more) => ask('files.search', { query, ...more })
  const lines = async (query, more) => (await search(query, { includePattern: 'b.md', ...more })).files.flatMap(file => file.matches.map(match => [match.line, match.column]))
  assert.deepEqual((await search('école')), { totalMatches: 1, truncated: false, files: [{ filePath: root + '/b.md', relativePath: 'b.md', matchCount: 1,
    matches: [{ line: 5, column: 1, matchLength: 5, lineContent: 'ÉCOLE cat' }] }] })
  assert.deepEqual(names(await search('cat')), ['.claude/s.json', 'b.md', 'src/deep/y.tsx', 'src/x.ts'])
  assert.deepEqual(await lines('cat'), [[1, 1], [2, 1], [5, 7]])
  assert.deepEqual(await lines('cat', { caseSensitive: true, wholeWord: true }), [[5, 7]])
  assert.deepEqual(await lines('a.c'), [[3, 1]])
  assert.deepEqual(await lines('^a.c$', { useRegex: true }), [[3, 1], [4, 1]])
  assert.deepEqual(names(await search('--help')), ['-e.txt'])
  await assert.rejects(search('a(', { useRegex: true }), { code: 'invalid_search' })
  const found = async (includePattern, excludePattern) => names(await search('cat', { includePattern, excludePattern }))
  assert.deepEqual(await found('*.{ts,tsx}'), ['src/deep/y.tsx', 'src/x.ts'])
  assert.deepEqual(await found('src/*'), ['src/deep/y.tsx', 'src/x.ts'])
  assert.deepEqual(await found('./src, !deep'), ['src/x.ts'])
  assert.deepEqual(await found('', 'src/, .claude'), ['b.md'])
  assert.deepEqual(await found('../*'), [])
  const matches = (glob, file) => new RegExp(globExpression(glob), 's').test(file)
  for (const [glob, file, yes] of [['**/a', 'a', true], ['**/a', 'x/y/a', true], ['a/**', 'a', false], ['a/**/b', 'a/b', true], ['a/*', 'a/b/c', false],
    ['[!a]?.x', 'bc.x', true], ['[!a]?.x', 'ab.x', false], ['a\\*', 'a*', true], ['a.b', 'axb', false], ['(a|b)+', '(a|b)+', true]]) assert.equal(matches(glob, file), yes, glob)
})

test('limits of a folder are said, and a pattern that never ends does not hold up the host', async t => {
  const few = opened(t, { limits: { folder: { files: 3 } } })
  for (const name of ['a.md', 'b.md', 'c.md', 'd/e.md']) few.put(name, 'x\n')
  const listed = await few.ask('files.list')
  assert.deepEqual([listed.totalCount, listed.truncated], [3, true])
  assert.equal((await few.ask('files.searchPaths', { query: 'md' })).truncated, true)
  // A bare list has no room to say that it is not whole.
  await assert.rejects(few.ask('files.listAll'), { code: 'listing_too_large' })
  assert.equal((await few.ask('files.listAll', { maxResults: 2 })).length, 2)
  await assert.rejects(few.ask('files.listMarkdownDocuments'), { code: 'markdown_document_listing_capacity' })
  assert.deepEqual(await walkFolder(few.root, { time: 0 }), { files: [], stopped: true, unreadable: false })

  const { ask, put, root } = opened(t)
  put('b.txt', 'a'.repeat(40) + '!\n'); put('many.txt', 'x\n'.repeat(3000)); put('closed/x.txt', 'x\n')
  const started = performance.now()
  assert.equal((await ask('files.search', { query: '(a+)+$', useRegex: true })).truncated, true)
  await assert.rejects(ask('files.search', { query: 'a', includePattern: '*a'.repeat(40) + 'z' }).then(answer => {
    assert.deepEqual(answer.files, []); throw Object.assign(new Error(), { code: 'invalid_argument' })
  }), { code: 'invalid_argument' })
  assert.ok(performance.now() - started < 10_000)
  const most = await ask('files.search', { query: 'x', maxResults: 5 })
  assert.deepEqual([most.totalMatches, most.truncated], [5, true])
  chmodSync(root + '/closed', 0)
  t.after(() => { if (existsSync(root + '/closed')) chmodSync(root + '/closed', 0o700) })
  assert.equal((await ask('files.list')).truncated, true)
  chmodSync(root + '/closed', 0o700)
})

test('quick open and the Markdown list work without git', async t => {
  const { ask, page, put, root, worktree } = opened(t)
  for (const name of ['index.md', 'src/index.ts', 'inner/index.ts', 'node_modules/index.js']) put(name, '')
  assert.deepEqual(await ask('files.searchPaths', { query: 'index', limit: 1, excludePaths: [root + '/inner'] }),
    { worktree: 'folder:h-1', rootPath: root, files: [{ relativePath: 'index.md', basename: 'index.md', kind: 'text' }],
      totalCount: 2, truncated: true, quickOpenSearchVersion: 3 })
  assert.deepEqual(await ask('files.listMarkdownDocuments'), [{ filePath: root + '/index.md', relativePath: 'index.md', basename: 'index.md', name: 'index' }])
  assert.equal((await page.stream('files.searchPaths', { worktree, query: 'index' })).length, 1)
})

test('a folder that belongs to a repository elsewhere is told from one that belongs to none, when asked', async t => {
  const { ask, homes, outer, place, root } = opened(t)
  const asked = async () => (await ask('git.status', { includeOuterRepository: true })).insideRepository
  assert.equal(await asked(), true)
  // A linked worktree: its `.git` is a file.
  const linked = path.join(place.dir, 'linked')
  place.git(outer, 'worktree', 'add', '-q', '--detach', linked)
  homes.set('h-1', realpathSync(linked))
  assert.equal(await asked(), true)
  assert.match((await ask('git.status', { includeOuterRepository: true })).readError, /not a git repository/)
  const alone = path.join(place.dir, 'alone')
  mkdirSync(alone); homes.set('h-1', realpathSync(alone))
  assert.equal(await asked(), undefined)
  homes.set('h-1', root)
  assert.equal((await ask('git.status')).insideRepository, undefined)
})

// Each of these makes git look further up unless it is told not to.
const disguises = { 'no .git at all': () => {}, 'an empty .git folder': root => mkdirSync(root + '/.git'),
  'a .git file that leads nowhere': root => writeFileSync(root + '/.git', 'gitdir: /not/there\n'),
  'a .git file that leads to the outer repository': (root, outer) => writeFileSync(root + '/.git', `gitdir: ${outer}/.git\n`),
  'a .git link to the outer repository': (root, outer) => symlinkSync(outer + '/.git', root + '/.git'),
  'a repository of its own whose files are elsewhere': (root, outer) => {
    mkdirSync(root + '/.git/refs', { recursive: true }); mkdirSync(root + '/.git/objects')
    writeFileSync(root + '/.git/HEAD', 'ref: refs/heads/main\n')
    writeFileSync(root + '/.git/config', `[core]\n\trepositoryformatversion = 0\n\tworktree = ${outer}\n`)
  } }
for (const [what, prepare] of Object.entries(disguises)) {
  test(`the repository around a folder is never used: ${what}`, async t => {
    const { ask, outer, place, put, root } = opened(t)
    put('soul.md', 'x\n')
    prepare(root, outer)
    const look = () => [place.git(outer, 'status', '--porcelain', '--untracked-files=all'), place.git(outer, 'for-each-ref'), place.git(outer, 'ls-files', '-s')]
    const before = look()
    assert.deepEqual(await ask('git.status'), { entries: [], conflictOperation: 'unknown',
      readError: 'fatal: not a git repository (or any of the parent directories): .git' })
    assert.deepEqual(await ask('git.checkIgnored', { paths: ['soul.md'] }), [])
    assert.deepEqual(await ask('git.upstreamStatus'), { hasUpstream: false, ahead: 0, behind: 0 })
    assert.equal(await ask('git.conflictOperation'), 'unknown')
    const { summary, entries } = await ask('git.branchCompare', { baseRef: 'main' })
    assert.deepEqual([summary.status, summary.errorMessage, summary.baseOid, entries], ['error', NOT_REPOSITORY.message, null, []])
    for (const [method, params] of [['diff', { filePath: 'soul.md' }], ['branchDiff', { filePath: 'soul.md' }], ['history'], ['refs'], ['localBranches'],
      ['stage', { filePath: 'soul.md' }], ['unstage', { filePath: 'soul.md' }], ['bulkStage', { filePaths: ['soul.md'] }], ['bulkStage', { filePaths: [], scope: 'all' }],
      ['bulkUnstage', { filePaths: ['soul.md'] }], ['commit', { message: 'x' }]]) {
      await assert.rejects(ask('git.' + method, params), NOT_REPOSITORY, method)
    }
    assert.deepEqual(await ask('files.listAll'), ['soul.md'])
    assert.deepEqual(names(await ask('files.search', { query: 'x' })), ['soul.md'])
    assert.deepEqual(names(await ask('files.search', { query: 'gitdir' })), [])
    assert.deepEqual(names(await ask('files.search', { query: 'one' })), [])
    assert.deepEqual(look(), before)
  })
}

test('git bound to a folder does not climb, even when nobody looked first', async t => {
  const { place, root } = opened(t)
  const { gitWithin } = await import('../core/repo/git.mjs')
  const git = gitWithin(place.runner, realpathSync(root))
  assert.equal((await place.runner(root, ['rev-parse', '--show-toplevel'])).code, 0)
  assert.equal((await git(root, ['rev-parse', '--show-toplevel'])).code, 128)
  assert.equal((await git.run(root, ['rev-parse', '--show-toplevel'])).code, 128)
})

test('a folder that is a repository itself is used as one', async t => {
  const { ask, outer, place, put, root } = opened(t)
  place.repository('outer/state/bots/ada')
  put('.gitignore', 'secret\n'); put('secret', 'needle\n'); put('new.md', 'needle\n')
  const { entries, branch } = await ask('git.status')
  assert.deepEqual([branch, entries.map(entry => entry.path)], ['refs/heads/main', ['.gitignore', 'new.md']])
  assert.deepEqual(names(await ask('files.search', { query: 'needle' })), ['new.md'])
  assert.deepEqual(await ask('files.listAll'), ['.gitignore', 'a.txt', 'new.md'])
  await ask('git.stage', { filePath: 'new.md' })
  assert.deepEqual(await ask('git.commit', { message: 'from the page' }), { success: true })
  assert.equal(place.git(root, 'log', '-1', '--format=%s'), 'from the page')
  assert.equal(place.git(outer, 'rev-list', '--count', 'HEAD'), '1')
  assert.equal((await ask('git.history')).items.length, 2)
})

test('a folder that is gone, unknown, or no folder is no longer there', async t => {
  const { ask, homes, page, put, root } = opened(t)
  put('a.md', 'x')
  const gone = { code: 'selector_not_found', message: 'This workspace is no longer there.' }
  await assert.rejects(page.ask('files.readDir', { worktree: 'id:folder:other', relativePath: '' }), gone)
  await assert.rejects(page.ask('git.status', { worktree: 'folder:other' }), gone)
  homes.set('file', root + '/a.md')
  await assert.rejects(page.ask('files.list', { worktree: 'folder:file' }), gone)
  renameSync(root, root + '-moved')
  for (const method of ['files.readDir', 'files.search', 'files.write', 'git.status', 'git.commit', 'worktree.show', 'worktree.rm']) {
    await assert.rejects(ask(method, { relativePath: 'a.md', query: 'x', content: '', message: 'x' }), gone, method)
  }
  assert.equal((await page.stream('files.watch', { worktree: 'id:folder:h-1' })).at(-1).error.code, 'selector_not_found')
  assert.equal(existsSync(root), false)
  const { page: without } = opened(t, { folderOf: undefined })
  await assert.rejects(without.ask('files.list', { worktree: 'folder:h-1' }), gone)
  rmSync(root + '-moved', { recursive: true })
})

test('asked as if it were a worktree, a folder that is there is not called gone and nothing happens to it', async t => {
  const { ask, put, root } = opened(t)
  put('a.md', 'x')
  for (const [method, params] of [['worktree.show'], ['worktree.set', { comment: 'x' }], ['worktree.rm', { force: true }]]) {
    await assert.rejects(ask(method, params), { code: 'folder_workspace' }, method)
  }
  assert.equal(existsSync(root + '/a.md'), true)
})
