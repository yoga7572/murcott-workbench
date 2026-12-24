// What Murcott cannot do yet: it says so, touches nothing, and never leaves the page waiting.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { EMPTY_METHODS, REFUSED_METHODS } from '../core/repo/unbuilt.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t) {
  const place = scratch(t), root = place.repository('app'), page = projects(t, place)
  const { repo } = await page.ask('repo.add', { path: root })
  return { place, root, page, repo, worktree: `id:${repo.id}::${root}` }
}

test('every change that is not built is refused in words, asked either way, and the repository stays as it was', async t => {
  const { place, root, page, repo, worktree } = await opened(t)
  place.write(root + '/a.txt', 'changed\n')
  const look = () => [place.git(root, 'status', '--porcelain'), place.git(root, 'for-each-ref'), place.git(root, 'stash', 'list')]
  const before = look()
  for (const method of REFUSED_METHODS) {
    const params = { worktree, repo: repo.id, filePath: 'a.txt', relativePath: 'a.txt', message: 'x', content: '' }
    for (const answer of [await page.raw(method, params), (await page.stream(method, params))[0]]) {
      assert.equal(answer.ok, false, method)
      assert.equal(answer.error.code, 'not_built', method)
      assert.match(answer.error.message, /^Murcott cannot do this yet: [a-z].+/, method)
    }
  }
  assert.deepEqual(look(), before)
})

test('every read that is not built has one answer, asked either way', async t => {
  const { page, repo, worktree } = await opened(t)
  for (const method of EMPTY_METHODS) {
    for (const answers of [[await page.raw(method, { worktree, repo: repo.id })], await page.stream(method, { worktree, repo: repo.id })]) {
      assert.equal(answers.length, 1, method)
      if (answers[0].ok) assert.ok(answers[0].result !== null && typeof answers[0].result === 'object', method)
      else assert.equal(answers[0].error.code, 'method_not_found', method)
    }
  }
  // Nobody looked for files a deletion would lose, so the answer must not read as "none".
  assert.equal((await page.ask('git.atRiskLocalFiles', { worktree })).complete, false)
})

test('the names are ones the page has, and none is both refused and answered', () => {
  const catalog = readFileSync(new URL('../desktop/src/shared/rpc-contract/rpc-params-catalog.generated.ts', import.meta.url), 'utf8')
  const all = [...REFUSED_METHODS, ...EMPTY_METHODS]
  assert.equal(new Set(all).size, all.length)
  assert.deepEqual(all.filter(name => !catalog.includes(`'${name}'`)), [])
})
