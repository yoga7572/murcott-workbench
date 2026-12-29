import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SESSION, botsOf, workspacesOf, coreEnv, findCoreProgram, findTermProgram, homeOf, placesOf } from '../shell/window/home.mjs'
import { PROGRAM } from '../shell/window/bundle.mjs'
import { openTerminals } from '../core/terminal/attach.mjs'
import { personsOwn } from '../core/terminal/without.mjs'
import { findCore } from '../core/terminal/core-process.mjs'
import { STUCK } from './patience.mjs'
import { macOnly, SHELL_HERE } from './platform.mjs'

const here = path => fileURLToPath(new URL(path, import.meta.url))
const REAL = process.env.MURCOTT_HERDR_CORE
test('a trial package defaults to a separate profile, backend, member folders and workspaces', () => {
  const env = { HOME: '/Users/tester' }
  const main = homeOf(env), trial = homeOf(env, true)
  assert.equal(main, '/Users/tester/Library/Application Support/Murcott')
  assert.equal(trial, main + ' Trial')
  const a = placesOf(main), b = placesOf(trial)
  for (const name of ['window', 'state', 'config', 'bots', 'run', 'bin']) {
    assert.ok(b[name].startsWith(trial + '/'))
    assert.notEqual(b[name], a[name])
  }
  assert.notEqual(workspacesOf(trial,env), workspacesOf(main,env))
  assert.equal(homeOf({ MURCOTT_HOME: '/isolated' }, true), '/isolated')
})
const run = (script, env, args = []) => new Promise((yes, no) => {
  const child = spawn('/bin/bash', [here('../shell/window/' + script), ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = '', stderr = ''
  child.stdout.on('data', d => { stdout += d }); child.stderr.on('data', d => { stderr += d })
  child.on('error', no); child.on('close', code => yes({ code, stdout, stderr }))
})
const program = (path, text) => { writeFileSync(path, '#!/bin/sh\n' + text); chmodSync(path, 0o755); return path }
// Short, because the backend's socket lives in it.
function place(t) {
  const root = realpathSync(mkdtempSync('/tmp/mwl-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('Murcott keeps its things in Application Support, or where MURCOTT_HOME says', () => {
  assert.equal(homeOf({ HOME: '/Users/a' }), '/Users/a/Library/Application Support/Murcott')
  assert.equal(homeOf({}), join(homedir(), 'Library/Application Support/Murcott'))
  assert.equal(homeOf({ HOME: '/Users/a', MURCOTT_HOME: '/x/y/' }), '/x/y')
  assert.throws(() => homeOf({ MURCOTT_HOME: 'x/y' }), /MURCOTT_HOME.*full path/)
})

test('bots and rooms get their folders inside the home, or where MURCOTT_BOTS_HOME says; every start asks the same place', () => {
  assert.equal(botsOf('/x/home', {}), '/x/home/bots')
  assert.equal(botsOf('/x/home', { MURCOTT_BOTS_HOME: '/mine/bots' }), '/mine/bots')
  const said = more => spawnSync(process.execPath, [here('../shell/window/backend.mjs'), 'bots'], { env: { HOME: '/Users/a', ...more }, encoding: 'utf8' }).stdout
  assert.equal(said({}), '/Users/a/Library/Application Support/Murcott/bots\n')
  assert.equal(said({ MURCOTT_HOME: '/x/y' }), '/x/y/bots\n')
  assert.equal(said({ MURCOTT_HOME: '/x/y', MURCOTT_BOTS_HOME: '/mine/bots' }), '/mine/bots\n')
  for (const script of ['start.sh', 'try.sh']) {
    const text = readFileSync(here('../shell/window/' + script), 'utf8')
    assert.match(text, /MURCOTT_BOTS_HOME="\$\(.*backend.* bots\)"/); assert.doesNotMatch(text, /\$HOME\/murcott/)
  }
})

test('a home behind a link is the folder it leads to, also before it is made: the socket must have one name', t => {
  const root = place(t)
  mkdirSync(join(root, 'real')); symlinkSync(join(root, 'real'), join(root, 'link'))
  assert.equal(homeOf({ MURCOTT_HOME: join(root, 'link') }), join(root, 'real'))
  assert.equal(homeOf({ MURCOTT_HOME: join(root, 'link/not/yet') }), join(root, 'real/not/yet'))
})

test('the backend gets a session and three folders of its own, all inside the home, and nothing of ours or of another backend', () => {
  const env = coreEnv({ PATH: '/bin', HOME: '/Users/a', HC_SOCKET: '/other.sock', HC_SESSION: 'other', HC_TERMINAL_ID: 't9',
    XDG_CONFIG_HOME: '/Users/a/.config', MURCOTT_HOST_TOKEN: 'secret', ELECTRON_RUN_AS_NODE: '1' }, '/x/home')
  assert.deepEqual(env, { PATH: '/bin', HOME: '/Users/a', HC_SESSION: SESSION, XDG_RUNTIME_DIR: '/x/home/run',
    XDG_STATE_HOME: '/x/home/core/state', XDG_CONFIG_HOME: '/x/home/core/config' })
})

test('a home too long for a socket is refused with the length, the limit and what to do', () => {
  const longest = '/' + 'a'.repeat(62)
  assert.equal(placesOf(longest).home, longest)
  assert.throws(() => placesOf(longest + 'a'), /too long.*104 bytes.*103.*MURCOTT_HOME/)
  assert.throws(() => placesOf('/' + '夾'.repeat(21)), /too long/, 'bytes are counted, not letters')
  assert.doesNotThrow(() => placesOf(join('/Users/somebody', 'Library/Application Support/Murcott')))
})

test('the programs: the one named, then the home\'s own; a missing one says where to get it', t => {
  const home = place(t), named = program(join(home, 'named'), ''), bin = join(home, 'bin')
  assert.throws(() => findCoreProgram({ env: {}, home }), error => error.message.includes(join(bin, PROGRAM)) &&
    /install-core\.sh/.test(error.message) && /MURCOTT_CORE/.test(error.message))
  mkdirSync(join(bin, PROGRAM, '..'), { recursive: true }); const own = program(join(bin, PROGRAM), '')
  assert.equal(findCoreProgram({ env: {}, home }), own)
  assert.equal(findCoreProgram({ env: { MURCOTT_CORE: named }, home }), named)
  assert.throws(() => findCoreProgram({ env: { MURCOTT_CORE: join(home, 'gone') }, home }), /MURCOTT_CORE.*gone/,
    'a name that is wrong is not passed over')
  assert.throws(() => findTermProgram({ env: {}, home, repo: home }), /murcott-term.*install-core\.sh.*MURCOTT_TERM/s)
  mkdirSync(join(home, 'shell/term/target/debug'), { recursive: true })
  const built = program(join(home, 'shell/term/target/debug/murcott-term'), '')
  assert.equal(findTermProgram({ env: {}, home, repo: home }), built)
  const installed = program(join(bin, 'murcott-term'), '')
  assert.equal(findTermProgram({ env: {}, home, repo: home }), installed)
})

test('install-core.sh copies both programs, writes down their hashes, and --check compares', { skip: macOnly('installs and signs an app with codesign') }, async t => {
  const root = place(t), home = join(root, 'home')
  const env = { ...process.env, MURCOTT_HOME: home, MURCOTT_CORE: program(join(root, 'c'), 'echo core\n'), MURCOTT_TERM: program(join(root, 'm'), 'echo term\n') }
  const first = await run('install-core.sh', env)
  assert.equal(first.code, 0, first.stderr)
  assert.match(readFileSync(join(home, 'bin/SHA256SUMS'), 'utf8'), /^[0-9a-f]{64} {2}terminals\/Murcott\.app\/Contents\/MacOS\/herdr-core\n[0-9a-f]{64} {2}murcott-term\n$/)
  assert.equal(readFileSync(join(home, 'bin', PROGRAM), 'utf8'), '#!/bin/sh\necho core\n')
  assert.ok(statSync(join(home, 'bin/murcott-term')).mode & 0o100)
  assert.equal(statSync(home).mode & 0o077, 0, 'nobody else looks in')
  assert.equal((await run('install-core.sh', env, ['--check'])).code, 0)
  writeFileSync(join(home, 'bin', PROGRAM), 'changed')
  const bad = await run('install-core.sh', env, ['--check'])
  assert.notEqual(bad.code, 0); assert.match(bad.stdout + bad.stderr, /herdr-core: FAILED/)
  const none = await run('install-core.sh', { ...env, MURCOTT_CORE: join(root, 'absent') })
  assert.notEqual(none.code, 0); assert.match(none.stderr, /absent/)
})

test('start.sh without a backend program opens nothing and says what is missing', { timeout: STUCK }, async t => {
  const home = place(t), env = { ...process.env, MURCOTT_HOME: home, MURCOTT_WINDOW_HIDDEN: '1' }
  delete env.MURCOTT_CORE
  const said = await run('start.sh', env)
  assert.notEqual(said.code, 0)
  assert.match(said.stderr, /install-core\.sh/)
  assert.doesNotMatch(said.stderr, /\n\s+at /, 'words, not a stack')
  assert.equal(existsSync(join(home, 'window')), false, 'no window was opened')
})

test('a terminal gets the person\'s own settings folders, not the backend\'s', { timeout: STUCK }, async t => {
  assert.deepEqual(personsOwn({ XDG_CONFIG_HOME: '/Users/a/cfg', HOME: '/Users/a' }),
    { base: { XDG_CONFIG_HOME: '/Users/a/cfg' }, unset: ['XDG_STATE_HOME', 'XDG_RUNTIME_DIR'] })
  const root = place(t), socket = join(root, 's'), asked = []
  const server = net.createServer(c => c.on('data', d => {
    for (const row of String(d).trim().split('\n').map(JSON.parse)) {
      asked.push(row)
      c.write(JSON.stringify({ jsonrpc: '2.0', id: row.id, result: { address: 't1', created_ms: 1 } }) + '\n')
    }
  }))
  await new Promise(yes => server.listen(socket, yes)); t.after(() => server.close())
  const started = async (own, spec) => {
    await openTerminals({ socket, bridge: '/none', ...personsOwn(own) }).create({ cwd: root, cols: 80, rows: 24, ...spec })
    const { argv, env } = asked.at(-1).params
    return { argv, env }
  }
  const oldShell = process.env.SHELL
  if (!oldShell) {
    process.env.SHELL = SHELL_HERE
    t.after(() => {
      if (oldShell === undefined) delete process.env.SHELL
      else process.env.SHELL = oldShell
    })
  }
  const cli = [SHELL_HERE, '-ilc', 'claude "$@"', 'claude', '', '--settings', '/s', '--', '-u X=1'], seat = { MURCOTT_SEAT: 's1' }
  const none = ['-u', 'XDG_CONFIG_HOME', '-u', 'XDG_STATE_HOME', '-u', 'XDG_RUNTIME_DIR']
  // A tab of a CLI and a tab of a shell: no empty value, the three taken out, the command itself untouched.
  assert.deepEqual(await started({}, { argv: cli, env: seat }), { argv: ['/usr/bin/env', ...none, ...cli], env: seat })
  assert.deepEqual(await started({}, { argv: ['/bin/sh'] }), { argv: ['/usr/bin/env', ...none, '/bin/sh'], env: {} })
  const shell = process.env.SHELL
  assert.deepEqual((await started({}, {})).argv, ['/usr/bin/env', ...none, shell, '-l'])
  // One the person has set comes along as it is; so does one this terminal is given.
  assert.deepEqual(await started({ XDG_STATE_HOME: '/Users/a/state' }, { argv: cli }),
    { argv: ['/usr/bin/env', ...none.slice(0, 2), ...none.slice(4), ...cli], env: { XDG_STATE_HOME: '/Users/a/state' } })
  assert.deepEqual(await started({ XDG_STATE_HOME: '/s' }, { argv: ['/bin/sh'], env: { XDG_CONFIG_HOME: '/given' } }),
    { argv: ['/usr/bin/env', '-u', 'XDG_RUNTIME_DIR', '/bin/sh'], env: { XDG_STATE_HOME: '/s', XDG_CONFIG_HOME: '/given' } })
  const all = { XDG_CONFIG_HOME: '/c', XDG_STATE_HOME: '/s', XDG_RUNTIME_DIR: '/r' }
  assert.deepEqual(await started(all, { argv: cli }), { argv: cli, env: all }, 'nothing to take out, nothing in front')
})

test('stop.sh with nothing running starts nothing', { timeout: STUCK }, async t => {
  const home = place(t), said = await run('stop.sh', { ...process.env, MURCOTT_HOME: home, MURCOTT_CORE: '/usr/bin/false' })
  assert.deepEqual([said.code, said.stdout], [0, 'Murcott\'s terminal backend is not running.\n'], said.stderr)
  assert.equal(await findCore({ session: SESSION, env: coreEnv(process.env, home) }), null)
})

test('real Core: started twice it is one, outlives who started it, and stop.sh lists and ends what runs', { skip: !REAL, timeout: STUCK }, async t => {
  const home = place(t), env = { ...process.env, MURCOTT_HOME: home, MURCOTT_CORE: REAL }
  t.after(() => run('stop.sh', env))
  const backend = () => spawnSync(process.execPath, [here('../shell/window/backend.mjs'), 'start'], { env, encoding: 'utf8' })
  const one = backend(), two = backend()
  assert.equal(one.status, 0, one.stderr)
  assert.equal(one.stdout, join(home, 'run/herdr-core', SESSION + '.sock') + '\n'); assert.equal(two.stdout, one.stdout)
  const own = coreEnv(process.env, home), found = await findCore({ session: SESSION, env: own })
  assert.ok(found.pid > 1); process.kill(found.pid, 0)
  const made = spawnSync(REAL, ['run', '--bg', '--json', '--no-parent', '--', '/bin/sleep', '987'], { env: own, cwd: home, encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const said = await run('stop.sh', env)
  assert.equal(said.code, 0, said.stderr); assert.match(said.stdout, /1 terminal.*\n.*t1.*sleep 987/); assert.match(said.stdout, /stopped/i)
  assert.throws(() => process.kill(found.pid, 0), { code: 'ESRCH' })
  assert.equal(await findCore({ session: SESSION, env: own }), null)
})

test('new workspaces are made inside the home, not in the person\'s own folder; what they picked wins', async () => {
  assert.equal(workspacesOf('/x/home', {}), '/x/home/workspaces')
  assert.equal(workspacesOf('/x/home', { MURCOTT_WORKSPACES_HOME: '/mine/ws' }), '/mine/ws')
  const { openSettings } = await import('../core/settings/store.mjs')
  const settings = openSettings({ path: ':memory:', home: '/home/me', env: { MURCOTT_WORKSPACES_HOME: '/x/home/workspaces' } })
  assert.equal(settings.workspaces().workspaceDir, '/x/home/workspaces')
  settings.update({ workspaceDir: '~/work' })
  assert.equal(settings.workspaces().workspaceDir, '/home/me/work')
  settings.close?.()
})
