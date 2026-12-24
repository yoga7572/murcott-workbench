// Finding files and text in a plain folder project of any size: nothing is missed without saying so.
import assert from 'node:assert/strict'
import { chmodSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { createCrawler, findSearchTool } from '../core/repo/crawl.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

const missing = findSearchTool() ? false : 'the search tool is not installed here'
async function opened(t, options = {}) {
  const place = scratch(t), root = path.join(place.dir, 'work')
  const put = (name, text = 'x\n') => place.write(path.join(root, name), text)
  put('top.md')
  const page = projects(t, place, typeof options === 'function' ? options(place) : options)
  const { repo } = await page.ask('repo.add', { path: root, kind: 'folder' })
  const worktree = `id:${repo.id}::${root}`
  return { place, root, put, page, ask: (method, params) => page.ask(method, { worktree, ...params }) }
}
const names = result => result.files.map(file => file.relativePath)

test('the ignore rules of each repository inside count, and what tools keep for themselves stays out', { skip: missing }, async t => {
  const { place, put, ask } = await opened(t)
  place.repository('work/shop')
  put('shop/.gitignore', 'dist/\n*.log\n'); put('shop/dist/target.js', 'needle\n'); put('shop/target.log', 'needle\n')
  put('shop/src/target.ts', 'a needle\nneedle needle\n'); put('node_modules/dep/target.js', 'needle\n')
  put('.vscode/target.json', '{"needle":1}\n'); put('deep/1/2/3/4/5/6/target.md', 'NEEDLE\n')
  put('image.bin', Buffer.from('needle\n\0\0needle\n'))
  const found = await ask('files.searchPaths', { query: 'target', limit: 32 })
  assert.deepEqual(names(found).sort(), ['.vscode/target.json', 'deep/1/2/3/4/5/6/target.md', 'shop/src/target.ts'])
  assert.deepEqual([found.truncated, found.incomplete, found.totalCount], [false, undefined, 3])
  // A folder listed in a moment is listed again, so what is new is there.
  put('new-target.md')
  assert.equal(names(await ask('files.searchPaths', { query: 'new-target' }))[0], 'new-target.md')

  const text = await ask('files.search', { query: 'needle' })
  assert.deepEqual(text.files.map(file => [file.relativePath, file.matches.map(match => [match.line, match.column])]),
    [['.vscode/target.json', [[1, 3]]], ['deep/1/2/3/4/5/6/target.md', [[1, 1]]], ['shop/src/target.ts', [[1, 3], [2, 1], [2, 8]]]])
  assert.equal(text.truncated, false)
  assert.deepEqual((await ask('files.search', { query: 'needle', includePattern: '*.ts, docs', caseSensitive: true })).files.map(file => file.relativePath), ['shop/src/target.ts'])
  assert.deepEqual((await ask('files.search', { query: 'needle', excludePattern: 'shop, *.md' })).files.map(file => file.relativePath), ['.vscode/target.json'])
  assert.equal((await ask('files.search', { query: 'ne+dle$', useRegex: true })).totalMatches, 3)
  assert.equal((await ask('files.search', { query: 'eedle', wholeWord: true })).totalMatches, 0)
  assert.equal((await ask('files.search', { query: '--files' })).totalMatches, 0)
  await assert.rejects(ask('files.search', { query: '(', useRegex: true }), { code: 'invalid_search' })
  assert.equal((await ask('files.search', { query: 'needle', maxResults: 2 })).truncated, true)
})

test('the whole list, a page of it, recent files and Markdown files', { skip: missing }, async t => {
  const { put, ask, root } = await opened(t)
  put('b/two.md'); put('a.ts')
  assert.deepEqual(await ask('files.listAll'), ['a.ts', 'b/two.md', 'top.md'])
  assert.deepEqual(await ask('files.listAll', { excludePaths: [root + '/b'] }), ['a.ts', 'top.md'])
  assert.equal((await ask('files.listAll', { maxResults: 2 })).length, 2)
  assert.deepEqual(await ask('files.listAll', { candidatePaths: ['a.ts', 'gone.ts', '../work/top.md', 'b'], maxResults: 4 }), ['a.ts'])
  assert.deepEqual([(await ask('files.list')).totalCount, (await ask('files.list')).truncated], [3, false])
  assert.deepEqual((await ask('files.listMarkdownDocuments')).map(row => row.relativePath), ['b/two.md', 'top.md'])
})

test('while names are still being collected the answer says so, and the next one has them all', async t => {
  // Stands in for the search tool: the upper folders at once, everything only once `go` exists.
  const { ask, place, page } = await opened(t, place => {
    const tool = path.join(place.dir, 'tool')
    writeFileSync(tool, `#!/bin/sh
case "$*" in *--max-depth*) printf 'near.md\\0'; exit 0;; esac
while [ ! -e "${place.dir}/go" ]; do sleep 0.05; done
printf 'near.md\\0far/away.md\\0'
`)
    chmodSync(tool, 0o755)
    return { crawler: createCrawler({ tool, times: { wait: 400, quick: 0 } }) }
  })
  let found
  // The stand-in may itself take a moment to start.
  for (let tries = 0; tries < 50; tries++) if (names(found = await ask('files.searchPaths', { query: 'md' })).length) break
  assert.deepEqual([names(found), found.truncated, found.incomplete], [['near.md'], true, true])
  // A list that is not whole must not pass for one.
  await assert.rejects(ask('files.listAll'), { code: 'listing_too_large' })
  await assert.rejects(ask('files.listMarkdownDocuments'), { code: 'markdown_document_listing_capacity' })
  place.write(path.join(place.dir, 'go'), '')
  for (let tries = 0; tries < 50 && found.incomplete; tries++) found = await ask('files.searchPaths', { query: 'md' })
  assert.deepEqual([names(found).sort(), found.truncated, found.incomplete], [['far/away.md', 'near.md'], false, undefined])
  await page.close()
})

test('closing ends a list and a search still being made', async t => {
  const { ask, page, place } = await opened(t, place => {
    const tool = path.join(place.dir, 'tool')
    writeFileSync(tool, `#!/bin/sh\necho $$ >> "${place.dir}/pids"\nexec sleep 60\n`)
    chmodSync(tool, 0o755)
    return { crawler: createCrawler({ tool, times: { wait: 100 } }) }
  })
  const search = assert.rejects(ask('files.search', { query: 'x' }), { code: 'cancelled' })
  assert.equal((await ask('files.searchPaths', { query: 'x' })).incomplete, true)
  const { readFileSync } = await import('node:fs')
  const pids = () => { try { return readFileSync(place.dir + '/pids', 'utf8').trim().split('\n').map(Number) } catch { return [] } }
  for (let tries = 0; tries < 200 && pids().length < 2; tries++) await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(pids().length, 2)
  await page.close()
  await search
  for (const pid of pids()) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('without the search tool the folder is walked, within limits that are told', async t => {
  const { ask, put } = await opened(t, { crawler: null, limits: { folder: { files: 1 } } })
  put('b.md')
  assert.equal((await ask('files.searchPaths', { query: 'md' })).truncated, true)
})
