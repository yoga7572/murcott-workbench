import './own-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { configOf, engineId, gapsOf, openSettings, projectProblem } from '../core/tasks/config.mjs'
import { findPrograms } from '../core/agent/cli.mjs'
import { made, place } from './tasks-fixture.mjs'

const found = { path: '/usr/bin::relative:/bin:/usr/bin', programs: { claude: '/opt/claude' } }
const config = (repo, root, more = {}) => configOf({ repo, engine: engineId(repo.id), settings: { checks: ['true'], base: 'HEAD' },
  found, socket: '/run/core.sock', dir: root, ...more })

test('the engine is told what the old app.json said, from what the host knows', t => {
  const root = place(t), repo = made(root, 'one'), { config: c, problem } = config(repo, root)
  assert.equal(problem, null)
  assert.deepEqual(c.project, { id: 'one', name: 'ONE', owner: 'owner', repo: repo.path, meta: join(root, 'meta/one'), checks: ['true'], base: 'HEAD' })
  assert.deepEqual(c.terminal, { backend: 'herdr', socket: '/run/core.sock' })
  assert.equal(c.worktrees.max, 5)
  assert.match(c.worktrees.parent.slice(root.length), /^\/workspaces\/one\.tasks-[0-9a-f]{8}$/)
  assert.equal(statSync(c.worktrees.parent).mode & 0o777, 0o700)
  assert.deepEqual([c.checks.auto, c.checks.seconds], [true, 600])
  assert.deepEqual(c.seats.map(({ path, ...s }) => s), [{ id: 'claude', name: 'Claude Code', vendor: 'anthropic', command: ['/opt/claude'] }])
  assert.match(c.seats[0].path, /^\/usr\/bin:\/bin:\//, 'only full paths, each once, the person\'s first')
  assert.deepEqual(gapsOf({ config: c, problem }), [])
  // Two projects whose folders have the same name do not count each other's working copies.
  assert.notEqual(config({ ...repo, id: 'two' }, root).config.worktrees.parent, c.worktrees.parent)
})
test('an id the engine would refuse gets a stand-in, always the same', () => {
  assert.equal(engineId('9f0c-ok'), '9f0c-ok')
  for (const id of ['..', 'a/b', '專案', 'x'.repeat(200)]) { assert.match(engineId(id), /^p-[0-9a-f]{24}$/); assert.equal(engineId(id), engineId(id)) }
})
test('.meta is followed to the folder it names; one that leads nowhere is said and replaced', t => {
  const root = place(t), notes = join(root, 'notes'), a = made(root, 'a'), b = made(root, 'b'), c = made(root, 'c')
  mkdirSync(notes); symlinkSync(notes, join(a.path, '.meta')); symlinkSync(join(root, 'gone'), join(b.path, '.meta'))
  assert.equal(config(a, root).config.project.meta, notes)
  const lost = config(b, root)
  assert.equal(lost.config.project.meta, join(root, 'meta/b'))
  assert.deepEqual(gapsOf(lost).map(g => [g.code, g.path]), [['meta_unusable', join(b.path, '.meta')]])
  mkdirSync(join(c.path, '.meta')); writeFileSync(join(c.path, '.meta/x.md'), 'x'); c.git('add', '.'); c.git('commit', '-qm', 'notes')
  assert.deepEqual(gapsOf(config(c, root)).map(g => g.code), ['meta_tracked'])
})
test('each thing a project lacks has its own reason, and none is an exception', t => {
  const root = place(t), repo = made(root, 'one'), plain = made(root, 'plain', { git: false }), empty = made(root, 'empty', { git: false })
  assert.equal(projectProblem(repo), null)
  assert.equal(projectProblem(plain).code, 'not_a_git_repository')
  assert.equal(projectProblem({ ...repo, kind: 'folder' }).code, 'not_a_git_repository')
  assert.equal(projectProblem({ ...repo, path: join(root, 'gone') }).code, 'project_folder_missing')
  mkdirSync(join(repo.path, 'inner'))
  assert.equal(projectProblem({ ...repo, path: join(repo.path, 'inner') }).code, 'not_a_git_repository', 'a folder of a repository is not one')
  empty.git('init', '-q')
  assert.deepEqual(gapsOf(config(empty, root)).map(g => g.code), ['base_missing'])
  const bare = config(repo, root, { settings: { checks: [], base: 'nowhere' }, found: { path: null, programs: {} }, socket: null })
  const gaps = gapsOf({ ...bare, trouble: 'Your shell did not finish.' })
  assert.deepEqual(gaps.map(g => g.code), ['no_checks', 'no_seat', 'no_terminal_backend', 'base_missing'])
  assert.equal(gaps[1].message, 'Your shell did not finish.')
  assert.ok(gaps.every(g => g.message))
})
test('settings are kept in one private file; an unreadable one is never written over', t => {
  const root = place(t), file = join(root, 'projects.json'), s = openSettings(file)
  assert.deepEqual(s.get('one'), { checks: [], base: 'HEAD' })
  assert.equal(existsSync(file), false, 'reading writes nothing')
  s.put('one', { checks: ['node --test'] }); s.put('one', { base: 'main' })
  assert.deepEqual(openSettings(file).get('one'), { checks: ['node --test'], base: 'main' })
  assert.equal(statSync(file).mode & 0o777, 0o600)
  s.put('one', { base: null }); assert.equal(s.get('one').base, 'HEAD')
  for (const wrong of [{ checks: [] }, { checks: [' '] }, { checks: 'true' }, { checks: Array(65).fill('true') }, { checks: [1] }, { base: '--x' }, { base: 'a b' }])
    assert.throws(() => s.put('one', wrong), { code: 'bad_request' }, JSON.stringify(wrong))
  assert.deepEqual(s.get('one').checks, ['node --test'])
  writeFileSync(file, '{"projects":')
  const broken = openSettings(file)
  assert.throws(() => broken.get('one'), { code: 'settings_unreadable' })
  assert.throws(() => broken.put('one', { checks: ['x'] }), { code: 'settings_unreadable' })
  assert.equal(readFileSync(file, 'utf8'), '{"projects":')
})
test('the CLI of a seat is a program on the PATH of the person\'s shell', async t => {
  const root = place(t), bin = join(root, 'bin'), shell = join(root, 'sh')
  mkdirSync(bin); writeFileSync(join(bin, 'claude'), '#!/bin/sh\n', { mode: 0o755 })
  writeFileSync(shell, `#!/bin/sh\nPATH='${bin}:/usr/bin:/bin'; export PATH\nexec /bin/sh -c "$2"\n`, { mode: 0o755 })
  assert.deepEqual(await findPrograms({ env: { SHELL: shell, PATH: '/usr/bin:/bin' } }), { path: bin + ':/usr/bin:/bin', programs: { claude: join(bin, 'claude') } })
})
