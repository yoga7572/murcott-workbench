// Staging, unstaging and committing from the page.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

async function opened(t, { limits, ...repository } = {}) {
  const place = scratch(t), root = place.repository('shop', repository), page = projects(t, place, { limits })
  const { id } = (await page.ask('repo.add', { path: root })).repo
  const worktree = `id:${id}::${root}`, git = (...args) => place.git(root, ...args)
  return { page, place, root, git, put: (name, text) => place.write(path.join(root, name), text),
    ask: (method, params) => page.ask('git.' + method, { worktree, ...params }),
    commit: message => page.ask('git.commit', { worktree, message }),
    // `-z` keeps odd names readable.
    staged: () => git('diff', '--cached', '--name-only', '--no-renames', '-z').split('\0').filter(Boolean),
    hook(name, script) {
      const file = path.join(root, '.git/hooks', name)
      place.write(file, '#!/bin/sh\n[ -z "$FIRST_RUN" ] || exit 0\n' + script)
      chmodSync(file, 0o755)
      // macOS looks a new program over before it runs for the first time, for up to three seconds (measured
      // 2026-12-25). That is not to come out of the few seconds a commit is given here.
      spawnSync(file, { env: { FIRST_RUN: '1' } })
    } }
}
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const until = async check => { for (let tries = 0; tries < 60 && !check(); tries++) await new Promise(resolve => setTimeout(resolve, 100)); return check() }

test('one file or several, staged and unstaged: changed, new, deleted, oddly named', async t => {
  const { ask, git, put, root, staged } = await opened(t)
  put('b.txt', 'b\n'); git('add', '.'); git('commit', '-qm', 'second')
  put('a.txt', 'changed\n')
  rmSync(path.join(root, 'b.txt'))
  const odd = ['-A', '--all', '*.txt', ':(top)x', 'two\nlines', '新 檔']
  for (const name of odd) put(name, 'x')
  assert.deepEqual(await ask('stage', { filePath: '*.txt' }), { ok: true })
  assert.deepEqual(staged(), ['*.txt'])
  assert.deepEqual(await ask('unstage', { filePath: '*.txt' }), { ok: true })
  assert.deepEqual(await ask('bulkStage', { filePaths: [...odd, 'b.txt'] }), { ok: true })
  assert.deepEqual(staged().sort(), [...odd, 'b.txt'].sort())
  await ask('bulkUnstage', { filePaths: ['-A', 'b.txt', 'two\nlines'] })
  assert.deepEqual(staged().sort(), ['*.txt', '--all', ':(top)x', '新 檔'].sort())
  assert.deepEqual(await ask('bulkStage', { filePaths: [] }), { ok: true })
  assert.equal(readFileSync(path.join(root, 'a.txt'), 'utf8'), 'changed\n')
})

test('unstaging before the first commit keeps the file', async t => {
  const { ask, put, root, git } = await opened(t, { commit: false })
  put('new.txt', 'x')
  await ask('stage', { filePath: 'new.txt' })
  assert.equal(git('ls-files'), 'new.txt')
  await ask('unstage', { filePath: 'new.txt' })
  assert.equal(git('ls-files'), '')
  assert.ok(existsSync(path.join(root, 'new.txt')))
})

test('paths that lead elsewhere are refused and stage nothing', async t => {
  const { ask, place, put, root, staged } = await opened(t)
  put('.gitignore', 'ignored\n'); put('ignored', 'x')
  place.write(path.join(place.dir, 'outside/f'), 'x')
  symlinkSync(path.join(place.dir, 'outside'), path.join(root, 'out'))
  for (const name of ['../outside/f', path.join(root, 'a.txt'), '', '.', '.git/config', '.GIT/config', 'out/f', 'not-there', 'n\0ul', 7]) {
    await assert.rejects(ask('stage', { filePath: name }), undefined, String(name))
    await assert.rejects(ask('bulkStage', { filePaths: ['.gitignore', name] }), undefined, String(name))
  }
  await assert.rejects(ask('stage', { filePath: 'ignored' }), { code: 'git_failed', message: /ignored by one of your \.gitignore files/ })
  await assert.rejects(ask('bulkStage', {}), { code: 'invalid_argument' })
  await assert.rejects(ask('bulkStage', { filePaths: [], scope: 'everything' }), { code: 'invalid_argument' })
  assert.deepEqual(staged(), [])
})

test('stage all and stage tracked say what they covered and leave conflicts alone', async t => {
  const { ask, git, put, staged } = await opened(t)
  put('a.txt', 'changed\n'); put('new.txt', 'x')
  assert.deepEqual(await ask('bulkStage', { filePaths: [], scope: 'tracked' }), { stagedScope: 'tracked' })
  assert.deepEqual(staged(), ['a.txt'])
  assert.deepEqual(await ask('bulkStage', { filePaths: [], scope: 'all' }), { stagedScope: 'all' })
  assert.deepEqual(staged(), ['a.txt', 'new.txt'])
  git('commit', '-qm', 'ours')
  git('checkout', '-qb', 'other', 'HEAD~1')
  put('a.txt', 'theirs\n'); git('commit', '-qam', 'theirs')
  assert.throws(() => git('merge', 'main'))
  put('later.txt', 'x')
  await ask('bulkStage', { filePaths: [], scope: 'all' })
  assert.match(git('status', '--porcelain'), /^UU a\.txt$/m)
  assert.match(git('status', '--porcelain'), /^A {2}later\.txt$/m)
  const refused = await ask('commit', { message: 'too early' })
  assert.equal(refused.success, false)
  assert.match(refused.error, /unmerged|unresolved/i)
})

test('a commit has the whole message, the user\'s own name, and nothing that was not staged', async t => {
  const { ask, commit, git, put } = await opened(t)
  put('a.txt', 'staged\n'); await ask('stage', { filePath: 'a.txt' })
  put('a.txt', 'later\n'); put('other.txt', 'x')
  const message = '--amend 標題 "quoted" $(touch pwned)\n\n# not a comment\n- body'
  assert.deepEqual(await commit(message), { success: true })
  assert.equal(git('log', '-1', '--format=%B'), message)
  assert.equal(git('log', '-1', '--format=%an <%ae> %cn'), 'Test <test@example.invalid> Test')
  assert.equal(git('rev-list', '--count', 'HEAD'), '2')
  assert.equal(git('show', 'HEAD:a.txt'), 'staged')
  assert.equal(git('show', '--name-only', '--format=', 'HEAD'), 'a.txt')
})

test('nothing staged or no message: refused, and no hook runs', async t => {
  const { ask, commit, git, hook, put, root } = await opened(t)
  hook('pre-commit', 'touch ran\n')
  put('a.txt', 'changed\n')
  assert.deepEqual(await commit('x'), { success: false, error: 'Nothing is staged, so there is nothing to commit.' })
  await ask('stage', { filePath: 'a.txt' })
  assert.equal((await commit(' \n')).success, false)
  await assert.rejects(ask('commit', {}), { code: 'invalid_argument' })
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  assert.equal(existsSync(path.join(root, 'ran')), false)
})

test('the first commit of a repository, and the end of a merge that changes nothing', async t => {
  const first = await opened(t, { commit: false })
  first.put('a.txt', 'x'); await first.ask('stage', { filePath: 'a.txt' })
  assert.deepEqual(await first.commit('first'), { success: true })
  const { commit, git, put } = await opened(t)
  git('checkout', '-qb', 'side'); put('b.txt', 'b'); git('add', '.'); git('commit', '-qm', 'side')
  git('checkout', '-q', 'main'); put('c.txt', 'c'); git('add', '.'); git('commit', '-qm', 'main')
  git('merge', '-q', '--no-commit', '-s', 'ours', 'side')
  assert.deepEqual(await commit('merged'), { success: true })
  assert.equal(git('rev-list', '--parents', '-1', 'HEAD').split(' ').length, 3)
})

test('a hook that says no: its words come back, nothing is committed, and what was staged stays', async t => {
  const { ask, commit, git, hook, put, root, staged } = await opened(t)
  hook('pre-commit', 'echo "lint: 第 3 行"\necho "second line" >&2\nexit 1\n')
  put('a.txt', 'changed\n'); await ask('stage', { filePath: 'a.txt' })
  const answer = await commit('x')
  assert.deepEqual(answer, { success: false, error: 'lint: 第 3 行\nsecond line\n' })
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  assert.deepEqual(staged(), ['a.txt'])
  assert.equal(existsSync(path.join(root, '.git/index.lock')), false)
  hook('pre-commit', 'exit 0\n')
  assert.deepEqual(await commit('x'), { success: true })
})

test('a hook that never ends is stopped with its children, and the repository can be used at once', async t => {
  const { ask, commit, git, hook, put, root, staged } = await opened(t, { limits: { commitTimeout: 4000 } })
  // It does not listen to a polite request, and it started something itself.
  hook('pre-commit', 'trap "" TERM\necho waiting\nsleep 300 &\necho $! > child\necho $$ > self\nwait\nsleep 300\n')
  put('a.txt', 'changed\n'); await ask('stage', { filePath: 'a.txt' })
  const running = commit('x')
  assert.ok(await until(() => existsSync(path.join(root, 'self'))))
  await assert.rejects(ask('stage', { filePath: 'child' }), { code: 'commit_running' })
  await assert.rejects(commit('again'), { code: 'commit_running' })
  const answer = await running
  assert.equal(answer.success, false)
  assert.match(answer.error, /^The commit was stopped after 4 seconds without finishing, and nothing was committed\.[^]*\n\nwaiting\n$/)
  const pids = ['child', 'self'].map(name => Number(readFileSync(path.join(root, name), 'utf8')))
  assert.ok(await until(() => !pids.some(alive)), 'the hook is gone')
  assert.equal(existsSync(path.join(root, '.git/index.lock')), false)
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  assert.deepEqual(staged(), ['a.txt'])
  hook('pre-commit', 'exit 0\n')
  assert.deepEqual(await commit('x'), { success: true })
})

test('when only the hook after the commit hangs, the commit counts', async t => {
  const { ask, commit, git, hook, put } = await opened(t, { limits: { commitTimeout: 1500 } })
  hook('post-commit', 'sleep 300\n')
  put('a.txt', 'changed\n'); await ask('stage', { filePath: 'a.txt' })
  assert.deepEqual(await commit('done'), { success: true })
  assert.equal(git('log', '-1', '--format=%s'), 'done')
})

test('signing that wants a password fails or is stopped, and commits nothing', async t => {
  const { ask, commit, git, place, put } = await opened(t, { limits: { commitTimeout: 1500 } })
  const signer = path.join(place.dir, 'signer')
  place.write(signer, '#!/bin/sh\nsleep 300\n'); chmodSync(signer, 0o755)
  git('config', 'commit.gpgSign', 'true'); git('config', 'gpg.program', signer)
  put('a.txt', 'changed\n'); await ask('stage', { filePath: 'a.txt' })
  const answer = await commit('signed')
  assert.equal(answer.success, false)
  assert.match(answer.error, /waiting for a password/)
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
})

test('a hook that leaves something running does not keep the page waiting', async t => {
  const { ask, commit, hook, put, root } = await opened(t)
  hook('pre-commit', 'sleep 20 &\necho $! > left\n')
  put('a.txt', 'changed\n'); await ask('stage', { filePath: 'a.txt' })
  const started = performance.now()
  assert.deepEqual(await commit('x'), { success: true })
  assert.ok(performance.now() - started < 10_000)
  process.kill(Number(readFileSync(path.join(root, 'left'), 'utf8')))
})

test('a paused git am is not committed into', async t => {
  const { ask, commit, git, put, root } = await opened(t)
  put('a.txt', 'changed\n'); await ask('stage', { filePath: 'a.txt' })
  mkdirSync(path.join(root, '.git/rebase-apply'))
  put('.git/rebase-apply/applying', '')
  assert.equal((await commit('x')).errorCode, 'gitAmInProgress')
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
})

// The shell makes the file first and writes the number into it a moment later.
async function hookPids(root) {
  const read = () => ['child', 'self'].map(name => existsSync(path.join(root, name)) && Number(readFileSync(path.join(root, name), 'utf8')))
  assert.ok(await until(() => read().every(Boolean)), 'the hook runs')
  return read()
}
const SLOW_HOOK = 'sleep 300 &\necho $! > child\necho $$ > self\nwait\n'

test('closing ends a commit that waits for its hook, with everything the hook started; nothing lands later', async t => {
  // The second hook does not listen to a polite request.
  for (const deaf of ['', 'trap "" TERM\n']) {
    const { ask, commit, git, hook, page, put, root, staged } = await opened(t)
    hook('pre-commit', deaf + SLOW_HOOK + 'exit 0\n')
    put('a.txt', 'changed\n'); await ask('stage', { filePath: 'a.txt' })
    const running = commit('late').then(() => 'answered', error => error.code)
    const pids = await hookPids(root)
    assert.ok(pids.every(alive))
    await page.close()
    assert.deepEqual(pids.filter(alive), [], 'they are gone when close has settled')
    assert.equal(await running, 'cancelled')
    assert.equal(existsSync(path.join(root, '.git/index.lock')), false)
    assert.equal(git('rev-list', '--count', 'HEAD'), '1')
    assert.deepEqual(staged(), ['a.txt'])
  }
})

test('closing also ends a hook of a new worktree, and starts no git after that', async t => {
  const { hook, page, root } = await opened(t), { repos: [{ id }] } = await page.ask('repo.list')
  hook('post-checkout', `cd "${root}"\n` + SLOW_HOOK)
  const making = page.ask('worktree.create', { repo: id, name: 'slow' }).then(() => 'made', error => error.code)
  const pids = await hookPids(root)
  await page.close()
  assert.deepEqual(pids.filter(alive), [])
  assert.notEqual(await making, 'made')
  await assert.rejects(page.ask('git.status', { worktree: `id:${id}::${root}` }))
})
