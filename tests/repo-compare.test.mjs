import test from 'node:test'
import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t, { commit = true } = {}) {
  const place = scratch(t), root = place.repository('shop', { commit }), page = projects(t, place)
  const { id } = (await page.ask('repo.add', { path: root })).repo, worktree = `id:${id}::${root}`
  const write = (name, content) => place.write(path.join(root, name), content)
  const git = (...args) => place.git(root, ...args)
  return { ...page, place, root, repo: id, worktree, write, git,
    commit(message) { git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD') },
    compare: baseRef => page.ask('git.branchCompare', { worktree, baseRef }),
    diff: (filePath, more) => page.ask('git.diff', { worktree, filePath, staged: false, ...more }) }
}
const text = (originalContent, modifiedContent) =>
  ({ kind: 'text', originalContent, modifiedContent, originalIsBinary: false, modifiedIsBinary: false })

test('a branch against its base: ahead, behind, and only its own changes', async t => {
  const { commit, compare, git, write } = await opened(t)
  write('gone.txt', 'gone\n')
  write('old name.txt', '1\n2\n3\n4\n5\n6\n')
  const mergeBase = commit('second')
  git('checkout', '-qb', 'feature/x')
  write('a.txt', 'one\nzwei\ndrei\n')
  write('新.txt', 'x\n')
  git('rm', '-q', 'gone.txt')
  git('mv', 'old name.txt', 'new name.txt')
  commit('mine')
  git('commit', '-q', '--allow-empty', '-m', 'empty')
  const headOid = git('rev-parse', 'HEAD')
  git('checkout', '-q', 'main')
  write('theirs.txt', '')
  const baseOid = commit('theirs')
  git('checkout', '-q', 'feature/x')
  assert.deepEqual(await compare('main'), {
    summary: { baseRef: 'main', baseOid, compareRef: 'feature/x', headOid, mergeBase, changedFiles: 4, status: 'ready', commitsAhead: 2, commitsBehind: 1 },
    entries: [
      { path: 'a.txt', status: 'modified', added: 2, removed: 1 },
      { path: 'gone.txt', status: 'deleted', added: 0, removed: 1 },
      { path: 'new name.txt', status: 'renamed', oldPath: 'old name.txt', added: 0, removed: 0 },
      { path: '新.txt', status: 'added', added: 1, removed: 0 }
    ]
  })
})

test('the same commit is nothing to compare; a base that is not there says so; so do unrelated histories', async t => {
  const { ask, compare, git, worktree } = await opened(t), head = git('rev-parse', 'HEAD')
  assert.deepEqual(await compare('main'), { summary: { baseRef: 'main', baseOid: head, compareRef: 'main', headOid: head, mergeBase: head,
    changedFiles: 0, status: 'ready', commitsAhead: 0, commitsBehind: 0 }, entries: [] })
  for (const wrong of ['nowhere', 'origin/main', '--all']) {
    const { summary, entries } = await compare(wrong)
    assert.deepEqual([summary.status, summary.baseOid, entries], ['invalid-base', null, []])
    assert.ok(summary.errorMessage)
  }
  await assert.rejects(ask('git.branchCompare', { worktree }), { code: 'invalid_argument' })
  git('checkout', '-q', '--orphan', 'other')
  git('commit', '-qm', 'unrelated')
  assert.equal((await compare('main')).summary.status, 'no-merge-base')
  git('checkout', '-q', '--detach')
  assert.equal((await compare('other')).summary.compareRef, 'HEAD')
})

test('before the first commit there is no comparison, but a new file still has a diff', async t => {
  const { compare, diff, git, write } = await opened(t, { commit: false })
  assert.equal((await compare('main')).summary.status, 'unborn-head')
  write('new.txt', 'new\n')
  git('add', '.')
  assert.deepEqual(await diff('new.txt', { staged: true }), text('', 'new\n'))
})

test('a name with a slash means the remote branch first, and a tag never hides a branch', async t => {
  const { compare, commit, git, write } = await opened(t)
  const first = git('rev-parse', 'HEAD')
  git('update-ref', 'refs/remotes/origin/main', first)
  write('b.txt', '')
  const second = commit('second')
  git('branch', 'origin/main')
  git('tag', 'main', first)
  assert.equal((await compare('origin/main')).summary.baseOid, first)
  assert.equal((await compare('main')).summary.baseOid, second)
})

test('one file in the working tree: changed, staged and changed again, new, deleted, renamed', async t => {
  const { diff, git, root, write } = await opened(t)
  write('a.txt', 'staged\n')
  git('add', '.')
  write('a.txt', 'later\n')
  assert.deepEqual(await diff('a.txt'), text('staged\n', 'later\n'))
  assert.deepEqual(await diff('a.txt', { staged: true }), text('one\ntwo\n', 'staged\n'))
  assert.deepEqual(await diff('a.txt', { compareAgainstHead: true }), text('one\ntwo\n', 'later\n'))
  write('dir/[new].txt', 'new\n')
  assert.deepEqual(await diff('dir/[new].txt'), text('', 'new\n'))
  write(':(odd).txt', 'odd\n') // git would read this name as an instruction
  git('add', '-A')
  assert.deepEqual(await diff(':(odd).txt'), text('odd\n', 'odd\n'))
  git('checkout', '-q', 'HEAD', '--', 'a.txt')
  rmSync(path.join(root, 'a.txt'))
  assert.deepEqual(await diff('a.txt'), text('one\ntwo\n', ''))
  git('checkout', '-q', '--', 'a.txt')
  git('mv', 'a.txt', 'b.txt')
  assert.deepEqual(await diff('b.txt', { staged: true, oldPath: 'a.txt' }), text('one\ntwo\n', 'one\ntwo\n'))
})

test('one file of a branch comparison, also renamed; only commits by their full id', async t => {
  const { ask, commit, git, worktree, write } = await opened(t)
  const mergeBase = git('rev-parse', 'HEAD')
  git('mv', 'a.txt', 'b.txt')
  write('new.txt', 'new\n')
  const headOid = commit('mine'), compare = { mergeBase, headOid }
  write('new.txt', 'not committed\n')
  const diff = (filePath, more) => ask('git.branchDiff', { worktree, compare, filePath, ...more })
  assert.deepEqual(await diff('new.txt'), text('', 'new\n'))
  assert.deepEqual(await diff('b.txt', { oldPath: 'a.txt' }), text('one\ntwo\n', 'one\ntwo\n'))
  assert.deepEqual(await diff('a.txt'), text('one\ntwo\n', ''))
  for (const wrong of [{ mergeBase, headOid: 'HEAD' }, { mergeBase: '--all', headOid }, {}, undefined]) {
    await assert.rejects(diff('new.txt', { compare: wrong }), { code: 'invalid_argument' })
  }
  await assert.rejects(diff('new.txt', { compare: { mergeBase, headOid: '1'.repeat(40) } }), { code: 'git_failed' })
  await assert.rejects(diff('../a.txt'), { code: 'invalid_relative_path' })
})

test('pictures come as base64, other binary files without content, a deleted one says it is deleted', async t => {
  const { commit, diff, root, write } = await opened(t), bytes = Buffer.from([137, 80, 78, 71, 0, 1])
  writeFileSync(path.join(root, 'pic.png'), bytes)
  writeFileSync(path.join(root, 'data.bin'), bytes)
  assert.deepEqual(await diff('pic.png'), { kind: 'binary', originalContent: '', modifiedContent: bytes.toString('base64'),
    originalIsBinary: false, modifiedIsBinary: true, isImage: true, mimeType: 'image/png' })
  assert.deepEqual(await diff('data.bin'), { kind: 'binary', originalContent: '', modifiedContent: '', originalIsBinary: false, modifiedIsBinary: true })
  commit('binaries')
  rmSync(path.join(root, 'data.bin'))
  assert.equal((await diff('data.bin')).modifiedDeleted, true)
  write('data.bin', 'text now')
  assert.deepEqual([(await diff('data.bin')).kind, (await diff('data.bin')).originalIsBinary], ['binary', true])
})

test('what is too large is said to be, not sent', async t => {
  const { commit, diff, root, write } = await opened(t)
  write('long.txt', '\n'.repeat(120_001))
  const long = await diff('long.txt')
  assert.deepEqual([long.modifiedContent, long.largeDiffRenderLimit.reason, long.largeDiffRenderLimit.lineCounts.modified], ['', 'line-count', 120_002])
  write('wide.txt', 'x'.repeat(5_000_000))
  await assert.rejects(diff('wide.txt'), { code: 'diff_too_large' })
  writeFileSync(path.join(root, 'huge.txt'), Buffer.alloc(10 * 1024 * 1024 + 1, 'x'))
  assert.equal((await diff('huge.txt')).tooLarge, true)
  commit('large')
  write('huge.txt', 'small\n')
  assert.equal((await diff('huge.txt')).tooLarge, true)
})

test('a submodule is compared by its commit, and nothing the repository configures is run', async t => {
  const { diff, git, place, write } = await opened(t), ran = path.join(place.dir, 'ran')
  const inner = place.repository('inner'), first = place.git(inner, 'rev-parse', 'HEAD')
  git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', inner, 'sub')
  assert.deepEqual(await diff('sub', { staged: true }), text('', `Subproject commit ${first}\n`))
  assert.deepEqual(await diff('sub'), text(`Subproject commit ${first}\n`, `Subproject commit ${first}\n`))
  write('.gitattributes', '*.txt diff=mine filter=mine\n')
  for (const key of ['diff.mine.textconv', 'diff.mine.command', 'filter.mine.smudge']) git('config', key, `touch '${ran}'; cat`)
  write('a.txt', 'changed\n')
  assert.deepEqual(await diff('a.txt'), text('one\ntwo\n', 'changed\n'))
  assert.throws(() => rmSync(ran), { code: 'ENOENT' })
})

test('without a connected service every review lookup answers none, in full shape', async t => {
  const { ask, repo, stream } = await opened(t)
  assert.deepEqual(await ask('hostedReview.forBranch', { repo, branch: 'main', reportReadOutcome: true }), { review: null, readOutcome: 'provider' })
  assert.equal(await ask('hostedReview.forBranch', { repo, branch: 'main' }), null)
  assert.deepEqual(await ask('hostedReview.getCreationEligibility', { repo, branch: 'main', base: null }), { provider: 'unsupported', review: null,
    reviewLookupOutcome: 'not_found', defaultBaseRef: 'main', head: 'main', canCreate: false, blockedReason: 'unsupported_provider', nextAction: null })
  assert.equal((await ask('hostedReview.getCreationEligibility', { repo, branch: '' })).blockedReason, 'detached_head')
  assert.equal((await ask('github.prForBranch', { repo, branch: 'main' })).kind, 'no-pr')
  const [answer] = await stream('github.prForBranch', { repo, branch: 'main' })
  assert.deepEqual([answer.result.kind, typeof answer.result.fetchedAt], ['no-pr', 'number'])
})
