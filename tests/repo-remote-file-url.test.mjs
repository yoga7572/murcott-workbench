import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { RpcError } from '../core/rpc/host.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

const cases = JSON.parse(readFileSync(new URL('./repo-fixtures/remote-file-url-cases.json', import.meta.url)))
const method = 'git.remoteFileUrl'
const address = 'git@github.com:murcott-example/not-a-repo.git'
const base = 'https://github.com/murcott-example/not-a-repo/blob/'
const secret = 'https://someone:not-a-token@github.com/murcott-example/not-a-repo.git'

async function opened(t, wrap, plain = false) {
  const place = scratch(t), root = plain ? path.join(place.dir, 'folder') : place.repository('shop')
  if (plain) mkdirSync(root)
  const runner = place.runner
  const git = wrap ? Object.assign((cwd, args, options) => wrap(runner, cwd, args, options), {
    run: runner.run, close: runner.close
  }) : runner
  const page = projects(t, place, { git })
  const { repo: { id } } = await page.ask('repo.add', { path: root, ...(plain ? { kind: 'folder' } : {}) })
  const query = (params = {}) => page.raw(method, { worktree: `id:${id}::${root}`, relativePath: 'file.ts', line: 1, ...params })
  return { place, root, page, id, query, git: (...args) => place.git(root, ...args) }
}

function real(answer, expected) {
  assert.equal(answer?._meta?.source, 'real')
  assert.equal(answer.ok, true)
  assert.equal(answer.result, expected)
}
function dispatched(page) {
  assert.equal(page.host.calls().find(row => row.method === method)?.source, 'real')
}
function noSecret(answer) {
  assert.doesNotMatch(JSON.stringify(answer), /not-a-token|someone/)
}
function remote(git, url = address) {
  git('remote', 'add', 'origin', url)
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
}
function fill(expected, head, first = head) {
  return expected?.replaceAll('<HEAD>', head).replaceAll('<FIRST>', first) ?? null
}
function quiet(t) {
  const outputs = []
  for (const key of ['log', 'warn', 'error']) {
    const original = console[key]
    console[key] = (...args) => { outputs.push(args.map(String).join(' ')) }
    t.after(() => { console[key] = original })
  }
  return () => assert.doesNotMatch(outputs.join('\n'), /not-a-token|someone/)
}

for (const row of cases.places) {
  test(`places: ${row.name}`, async t => {
    const { place, root, git, query } = await opened(t)
    const first = git('rev-parse', 'HEAD')
    let n = 0
    for (const step of row.steps) {
      if (step === 'commit') {
        place.write(path.join(root, 'file.ts'), String(++n))
        git('add', '.'); git('commit', '-qm', 'next')
      } else git(...step)
    }
    const head = row.name === 'no commit yet' ? '' : git('rev-parse', '--verify', 'HEAD^{commit}')
    real(await query(), fill(row.expected, head, first))
  })
}
for (const [index, row] of cases.addresses.entries()) {
  test(`addresses: ${index + 1}`, async t => {
    const check = quiet(t)
    const { git, query } = await opened(t)
    remote(git, row.address)
    const answer = await query()
    if (/not-a-token|someone/.test(row.address)) noSecret(answer)
    check()
    real(answer, fill(row.expected, git('rev-parse', 'HEAD')))
  })
}
for (const [index, row] of cases.lines.entries()) {
  test(`lines: ${index + 1}`, async t => {
    const { git, query } = await opened(t)
    remote(git, row.address)
    real(await query({ relativePath: row.relativePath, line: row.line, endLine: row.endLine }), fill(row.expected, git('rev-parse', 'HEAD')))
  })
}
test('a plain folder has no hosted file', async t => {
  const { query } = await opened(t, undefined, true)
  real(await query(), null)
})
for (const [label, fail] of [
  ['exit', () => ({ code: 128, stdout: '', stderr: secret })],
  ['throw', () => { throw new Error(secret) }]
]) {
  test(`remote read ${label} does not reveal credentials`, async t => {
    const check = quiet(t)
    const { git, query } = await opened(t, (run, cwd, args, opts) => args[0] === 'remote' && args[1] === '-v' ? fail() : run(cwd, args, opts))
    remote(git)
    const result = await query()
    noSecret(result); check()
    real(result, null)
  })
}
test('only local reads; refs, status and config do not change', async t => {
  const calls = []
  const { git, root, query } = await opened(t, (run, cwd, args, opts) => {
    calls.push({ args, opts }); return run(cwd, args, opts)
  })
  remote(git)
  const snapshot = () => [git('for-each-ref'), git('status', '--porcelain'), readFileSync(path.join(root, '.git/config'), 'utf8')]
  const before = snapshot()
  calls.length = 0
  real(await query(), fill(base + '<HEAD>/file.ts#L1', git('rev-parse', 'HEAD')))
  assert.deepEqual(snapshot(), before)
  assert.ok(calls.some(({ args }) => args.join(' ') === 'remote -v'))
  for (const { args, opts } of calls) {
    assert.ok(['remote', 'config', 'rev-parse', 'symbolic-ref', 'for-each-ref', 'worktree'].includes(args[0]), args.join(' '))
    if (args[0] === 'remote') assert.deepEqual(args, ['remote', '-v'])
    if (args[0] === 'config') assert.ok(args.includes('--get-regexp'))
    if (args[0] === 'worktree') assert.equal(args[1], 'list')
    assert.notEqual(opts?.lazy, true)
    assert.notEqual(opts?.userConfig, false)
    if (args[0] !== 'worktree') {
      assert.ok(opts?.timeout > 0 && opts.timeout <= 5000)
      assert.ok(opts.signal instanceof AbortSignal)
    }
  }
})
test('contains timeout falls back to upstream branch', async t => {
  let timedOut = false
  const { git, query, place, root } = await opened(t, (run, cwd, args, opts) => {
    if (args.some(arg => arg.startsWith('--contains='))) {
      timedOut = true
      throw new RpcError('git_timeout', secret)
    }
    return run(cwd, args, opts)
  })
  remote(git)
  git('config', 'branch.main.remote', 'origin'); git('config', 'branch.main.merge', 'refs/heads/main')
  place.write(path.join(root, 'file.ts'), 'next'); git('add', '.'); git('commit', '-qm', 'next')
  real(await query(), base + 'main/file.ts#L1')
  assert.ok(timedOut)
})
test('closed connection stops further git reads', async t => {
  const calls = []
  let active
  const { git, query, page } = await opened(t, (run, cwd, args, opts) => {
    if (active) calls.push(args)
    if (active && args[0] === 'remote' && args[1] === '-v') {
      page.connection.onClose()
      assert.equal(opts.signal.aborted, true)
      return { code: 0, stdout: 'origin\t' + address + ' (fetch)\n', stderr: '' }
    }
    return run(cwd, args, opts)
  })
  remote(git); active = true
  assert.equal(await query(), undefined)
  dispatched(page)
  assert.deepEqual(calls.at(-1), ['remote', '-v'])
})
for (const [params, code] of [
  [{ relativePath: '' }, 'invalid_relative_path'], [{ relativePath: '../a' }, 'invalid_relative_path'],
  [{ line: 0 }, 'invalid_argument'], [{ line: 1.5 }, 'invalid_argument'], [{ line: '1' }, 'invalid_argument'],
  [{ endLine: 0 }, 'invalid_argument'], [{ endLine: 1.5 }, 'invalid_argument']
]) {
  test(`refuses ${JSON.stringify(params)}`, async t => {
    const { git, query, page } = await opened(t)
    remote(git)
    const answer = await query(params)
    dispatched(page)
    assert.equal(answer.ok, false)
    assert.equal(answer.error.code, code)
    assert.equal(answer.error.message, code === 'invalid_argument' ? 'Invalid line'
      : 'The path has to stay inside this workspace, without empty, "." or ".." parts.')
  })
}
test('linked worktree uses its own HEAD; a new request reads current refs', async t => {
  const { git, place, root, id, query } = await opened(t)
  remote(git)
  const linked = path.join(place.dir, 'linked')
  git('worktree', 'add', '-qb', 'topic', linked)
  place.write(path.join(linked, 'file.ts'), 'next')
  place.git(linked, 'add', '.'); place.git(linked, 'commit', '-qm', 'next')
  const worktree = `id:${id}::${linked}`
  real(await query({ worktree }), base + 'main/file.ts#L1')
  place.git(linked, 'update-ref', 'refs/remotes/origin/topic', 'HEAD')
  real(await query({ worktree }), fill(base + '<HEAD>/file.ts#L1', place.git(linked, 'rev-parse', 'HEAD')))
  real(await query({ worktree: `id:${id}::${root}` }), fill(base + '<HEAD>/file.ts#L1', git('rev-parse', 'HEAD')))
})
test('a negative fetch refspec excludes even a containing tracking ref', async t => {
  const { git, query } = await opened(t)
  remote(git)
  git('config', '--add', 'remote.origin.fetch', '^refs/heads/main')
  git('branch', '-m', 'topic')
  real(await query(), null)
})
test('a tracking ref owned by two sources is not evidence of publication', async t => {
  const { git, query } = await opened(t)
  remote(git)
  git('config', '--add', 'remote.origin.fetch', '+refs/heads/shared:refs/remotes/origin/main')
  git('branch', '-m', 'topic')
  real(await query(), null)
})
test('a custom default ref maps back to the actual source branch', async t => {
  const { git, query, place, root } = await opened(t)
  git('remote', 'add', 'origin', address)
  git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/mine/*')
  git('update-ref', 'refs/remotes/mine/develop', 'HEAD')
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/mine/develop')
  place.write(path.join(root, 'file.ts'), 'next')
  git('add', '.'); git('commit', '-qm', 'next')
  real(await query(), base + 'develop/file.ts#L1')
})
test('an unborn HEAD has no link even if another branch exists', async t => {
  const { git, query } = await opened(t)
  remote(git)
  git('switch', '-q', '--orphan', 'empty')
  real(await query(), null)
})
for (const pathname of ['murcott-example/../not-a-repo', 'murcott-example/%2e%2e/not-a-repo',
  'murcott-example\\not-a-repo/x', 'murcott-example/not%2Fa-repo']) {
  test(`rejects unsafe original repository path ${pathname}`, async t => {
    const { git, query } = await opened(t)
    remote(git, 'https://github.com/' + pathname)
    real(await query(), null)
  })
}
test('a tracking ref deleted between reads falls back without reporting git output', async t => {
  let deleted = false
  const { git, query, place, root } = await opened(t, (run, cwd, args, opts) => {
    if (!deleted && args.some(arg => arg.startsWith('--contains='))) {
      deleted = true
      place.git(root, 'update-ref', '-d', 'refs/remotes/origin/main')
    }
    return run(cwd, args, opts)
  })
  remote(git)
  real(await query(), base + 'main/file.ts#L1')
  assert.ok(deleted)
  real(await query(), base + 'main/file.ts#L1')
})
