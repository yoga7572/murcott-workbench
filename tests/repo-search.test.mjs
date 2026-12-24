// Finding text and files in a worktree, as the search panel and the quick opener ask for it.
import assert from 'node:assert/strict'
import { mkdirSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { rankFiles } from '../core/repo/listing.mjs'
import { expandBraces, shownMatch, splitGlobs } from '../core/repo/search.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t, options) {
  const place = scratch(t), root = place.repository('shop'), page = projects(t, place, options)
  const { id } = (await page.ask('repo.add', { path: root })).repo
  const worktree = `id:${id}::${root}`
  return { page, place, root, worktree, put: (name, text) => place.write(path.join(root, name), text),
    search: (query, more) => page.ask('files.search', { worktree, query, ...more }),
    find: (query, more) => page.ask('files.searchPaths', { worktree, query, mode: 'quick-open', ...more }) }
}
const names = result => result.files.map(file => file.relativePath)

test('text is found with its place, asked either way; ignored files and .git are not searched', async t => {
  const { page, put, root, search, worktree } = await opened(t)
  put('.gitignore', 'dist/\n')
  put('dist/out.js', 'needle\n')
  put('src/one.js', 'x\r\n  Needle and needle\r\n')
  put('新 檔.txt', '前面 needle\n')
  const result = await search('needle')
  assert.deepEqual(result, { totalMatches: 3, truncated: false, files: [
    { filePath: root + '/src/one.js', relativePath: 'src/one.js', matchCount: 2, matches: [
      { line: 2, column: 3, matchLength: 6, lineContent: '  Needle and needle' },
      { line: 2, column: 14, matchLength: 6, lineContent: '  Needle and needle' }] },
    { filePath: root + '/新 檔.txt', relativePath: '新 檔.txt', matchCount: 1, matches: [
      { line: 1, column: 4, matchLength: 6, lineContent: '前面 needle' }] }] })
  const streamed = await page.stream('files.search', { worktree, query: 'needle' })
  assert.deepEqual(streamed.map(answer => answer.result), [result])
  assert.deepEqual(names(await search('repositoryformatversion')), [])
  assert.deepEqual(await search('not there at all'), { files: [], totalMatches: 0, truncated: false })
})

test('case, whole words and expressions only when asked for; typed text is otherwise taken literally', async t => {
  const { put, search } = await opened(t)
  put('b.txt', 'Cat\ncatalog\na.c\nabc\nÉCOLE\n[x](y)\n')
  const lines = async (query, more) => (await search(query, { includePattern: 'b.txt', ...more })).files.flatMap(file => file.matches.map(match => match.line))
  assert.deepEqual(await lines('cat'), [1, 2])
  assert.deepEqual(await lines('cat', { caseSensitive: true }), [2])
  assert.deepEqual(await lines('cat', { wholeWord: true }), [1])
  assert.deepEqual(await lines('a.c'), [3])
  put('w.txt', 'xfoo-bar foo-bar\n')
  assert.deepEqual((await search('foo-bar', { wholeWord: true })).files[0].matches.map(match => [match.column, match.matchLength]), [[10, 7]])
  assert.deepEqual(await lines('a.c', { useRegex: true }), [3, 4])
  assert.deepEqual(await lines('[x](y)'), [6])
  assert.deepEqual(await lines('école'), [5])
  assert.deepEqual(await lines('^\\w{3}$', { useRegex: true }), [1, 4])
  await assert.rejects(search('a(', { useRegex: true }), { code: 'invalid_search' })
  assert.deepEqual(names(await search('Cat\ncatalog')), [])
})

test('text that looks like an option or a path is only text', async t => {
  const { put, search } = await opened(t)
  put('b.txt', '--open-files-in-pager=touch pwned\n-e\n../a\n')
  for (const query of ['--open-files-in-pager=touch pwned', '-e', '../a']) assert.deepEqual(names(await search(query)), ['b.txt'], query)
  assert.deepEqual(names(await search('one', { includePattern: '-a.txt, ../*, :(top)x' })), [])
  assert.deepEqual(names(await search('one', { includePattern: '../shop/a.txt' })), [])
  for (const query of ['', 'a\0b', 7]) await assert.rejects(search(query), { code: 'invalid_argument' })
})

test('file patterns: names at any depth, folders, braces, rooted ones and exclusions', async t => {
  const { put, search } = await opened(t)
  for (const name of ['src/a.ts', 'src/deep/b.tsx', 'lib/src/c.ts', 'docs/d.md']) put(name, 'needle\n')
  const found = async (includePattern, excludePattern) => names(await search('needle', { includePattern, excludePattern }))
  assert.deepEqual(await found('*.{ts,tsx}'), ['lib/src/c.ts', 'src/a.ts', 'src/deep/b.tsx'])
  assert.deepEqual(await found('*.md, *.tsx'), ['docs/d.md', 'src/deep/b.tsx'])
  assert.deepEqual(await found('src'), ['lib/src/c.ts', 'src/a.ts', 'src/deep/b.tsx'])
  assert.deepEqual(await found('./src'), ['src/a.ts', 'src/deep/b.tsx'])
  assert.deepEqual(await found('*.ts, !lib'), ['src/a.ts'])
  assert.deepEqual(await found('', 'src/, docs'), [])
  assert.deepEqual(splitGlobs('a{b,c}, [x,y] ,, d\\,e'), ['a{b,c}', '[x,y]', 'd\\,e'])
  assert.deepEqual(expandBraces('{a,b{c,d}}.x'), ['a.x', 'bc.x', 'bd.x'])
  assert.throws(() => expandBraces('{a,b}'.repeat(12)), { code: 'invalid_argument' })
})

test('limits are said: number of matches, time, and a long line is cut around its match', async t => {
  const { put, search } = await opened(t, { limits: { searchTimeout: 1 } })
  put('many.txt', 'x x x\n'.repeat(3000))
  assert.equal((await search('x')).truncated, true)
  const { put: write, search: patient } = await opened(t)
  write('many.txt', 'x x x\n'.repeat(3000))
  const few = await patient('x', { maxResults: 4, includePattern: 'many.txt' })
  assert.deepEqual([few.totalMatches, few.truncated, few.files[0].matches.map(match => [match.line, match.column])],
    [4, true, [[1, 1], [1, 3], [1, 5], [2, 1]]])
  assert.equal((await patient('x', { maxResults: 100_000 })).totalMatches, 2000)
  write('long.txt', 'a'.repeat(900) + '😀needle' + 'b'.repeat(900) + '\n')
  const [match] = (await patient('needle')).files[0].matches
  assert.equal(match.column, 903)
  assert.equal(match.lineContent.slice(match.displayColumn - 1, match.displayColumn - 1 + match.displayMatchLength), 'needle')
  assert.ok(match.lineContent.length <= 502)
  assert.equal(shownMatch(1, 'c'.repeat(3000), 0, 3000).displayMatchLength, 500)
})

test('an expression that would never finish does not hold up the host', async t => {
  const { put, search } = await opened(t)
  put('b.txt', 'a'.repeat(40) + '!\n')
  const started = performance.now()
  await search('(a+)+$', { useRegex: true }).catch(error => assert.equal(error.code, 'invalid_search'))
  assert.ok(performance.now() - started < 10_000)
})

test('nothing outside the worktree is read, also where a folder has become a link', async t => {
  const { place, put, root, search } = await opened(t)
  place.write(path.join(place.dir, 'outside/secret.txt'), 'needle\n')
  put('d/secret.txt', 'needle\n')
  place.git(root, 'add', '.')
  rmSync(path.join(root, 'd'), { recursive: true })
  symlinkSync(path.join(place.dir, 'outside'), path.join(root, 'd'))
  symlinkSync(path.join(place.dir, 'outside/secret.txt'), path.join(root, 'link.txt'))
  assert.deepEqual(names(await search('needle')), [])
})

test('a file name with a line break in it is one file', async t => {
  const { find, put, search } = await opened(t)
  put('odd\nname.txt', 'needle\n')
  assert.deepEqual(names(await search('needle')), ['odd\nname.txt'])
  assert.deepEqual(names(await find('name.txt')), ['odd\nname.txt'])
})

test('quick open: best match first, ignored, deleted and excluded files left out', async t => {
  const { find, page, place, put, root, worktree } = await opened(t)
  put('.gitignore', '.env\n')
  for (const name of ['.env', 'src/index.ts', 'src/indexer/main.ts', 'i/n/d/e/x.txt', 'logo.png', 'gone.ts', '-dash.ts', 'inner/index.ts']) put(name, '')
  place.git(root, 'add', '--', 'gone.ts')
  rmSync(path.join(root, 'gone.ts'))
  const found = await find('index', { excludePaths: [root + '/inner'], includeIgnored: true })
  assert.deepEqual(names(found), ['src/index.ts', 'i/n/d/e/x.txt', 'src/indexer/main.ts'])
  assert.deepEqual({ ...found, files: found.files[0] }, { worktree: worktree.slice(3), rootPath: root, totalCount: 3, truncated: false,
    quickOpenSearchVersion: 3, files: { relativePath: 'src/index.ts', basename: 'index.ts', kind: 'text' } })
  assert.equal((await find('logo')).files[0].kind, 'binary')
  assert.deepEqual(names(await find('-dash')), ['-dash.ts'])
  assert.deepEqual([names(await find('.env')), names(await find('gone'))], [[], []])
  const one = await find('index', { limit: 1 })
  assert.deepEqual([one.files.length, one.totalCount, one.truncated], [1, 4, true])
  assert.deepEqual(await find('', { limit: 1 }), { worktree: worktree.slice(3), rootPath: root, files: [], totalCount: 0, truncated: false, quickOpenSearchVersion: 3 })
  assert.deepEqual((await page.stream('files.searchPaths', { worktree, query: 'logo' })).length, 1)
  await assert.rejects(find('x', { limit: 33 }), { code: 'invalid_argument' })
  assert.deepEqual(rankFiles(['a/readme.md', 'README.md', 'src/read/me.ts'], './read  ME'), ['README.md', 'a/readme.md', 'src/read/me.ts'])
})

test('the plain lists: all files, a page of them, those still there, and the Markdown ones', async t => {
  const { page, place, put, root, worktree } = await opened(t)
  for (const name of ['README.md', 'docs/b.MDX', 'z.js']) put(name, '')
  place.repository('shop/nested')
  symlinkSync('a.txt', path.join(root, 'link.txt'))
  place.git(root, 'add', 'link.txt')
  const all = ['README.md', 'a.txt', 'docs/b.MDX', 'z.js']
  assert.deepEqual(await page.ask('files.listAll', { worktree, maxResults: 20_001, includeIgnored: true }), all)
  assert.deepEqual(await page.ask('files.listAll', { worktree, maxResults: 2 }), all.slice(0, 2))
  assert.deepEqual(await page.ask('files.listAll', { worktree, candidatePaths: ['z.js', 'old.js', '../x'] }), ['z.js'])
  const list = await page.ask('files.list', { worktree })
  assert.deepEqual([names(list), list.totalCount, list.truncated], [all, 4, false])
  assert.deepEqual(await page.ask('files.listMarkdownDocuments', { worktree }), [
    { filePath: root + '/README.md', relativePath: 'README.md', basename: 'README.md', name: 'README' },
    { filePath: root + '/docs/b.MDX', relativePath: 'docs/b.MDX', basename: 'b.MDX', name: 'b' }])
  renameSync(root, root + '-moved')
  mkdirSync(root)
  await assert.rejects(page.ask('files.listAll', { worktree }))
})

test('ignored files come when they are asked for, after the others, without node_modules', async t => {
  const { find, page, put, root, worktree } = await opened(t)
  put('.gitignore', '.env\nout/\nnode_modules/\nskipped/\n')
  for (const name of ['.env', 'out/app.js', 'out/deep/map.js', 'out/node_modules/x.js', 'node_modules/y.js', 'skipped/z.js', 'src/app.js', 'pkg/.env']) put(name, '')
  const asked = { includeIgnored: true, excludePaths: [root + '/skipped'] }
  assert.deepEqual(names(await find('.env', asked)), ['.env', 'pkg/.env'])
  assert.deepEqual(names(await find('app', asked)), ['src/app.js', 'out/app.js'])
  assert.deepEqual([names(await find('y.js', asked)), names(await find('x.js', asked)), names(await find('z.js', asked))], [[], [], []])
  assert.deepEqual([names(await find('.env', { includeIgnored: false })), names(await find('app'))], [[], ['src/app.js']])
  const all = await page.ask('files.listAll', { worktree, ...asked })
  assert.deepEqual(all, ['.gitignore', 'a.txt', 'src/app.js', '.env', 'out/app.js', 'out/deep/map.js', 'pkg/.env'])
  assert.deepEqual(await page.ask('files.listAll', { worktree, ...asked, maxResults: 4 }), all.slice(0, 4))
  assert.deepEqual(await page.ask('files.listAll', { worktree, ...asked, candidatePaths: ['.env', 'gone'] }), ['.env'])
})
