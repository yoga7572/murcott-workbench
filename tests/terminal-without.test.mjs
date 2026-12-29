// Starting a program without some names of the environment, and telling what was asked for from what runs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { open } from '../core/terminal/herdr.mjs'
import { holdsWork, processes } from '../core/terminal/running.mjs'
import { asked, personsOwn, without } from '../core/terminal/without.mjs'
import { SHELL_HERE } from './platform.mjs'

const NAMES = ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR']
const BACKEND = Object.fromEntries(NAMES.map(name => [name, '/backend/' + name])) // what a terminal would inherit

test('a program started this way does not see the names the person has not set, and sees the others', () => {
  const seen = own => {
    const { base, unset } = personsOwn(own), [file, ...args] = without(unset, ['/usr/bin/env'])
    const { status, stdout } = spawnSync(file, args, { env: { ...BACKEND, KEPT: 'yes', ...base }, encoding: 'utf8' })
    assert.equal(status, 0)
    return Object.fromEntries(stdout.trim().split('\n').map(row => row.split(/=(.*)/s).slice(0, 2)))
  }
  assert.deepEqual(seen({}), { KEPT: 'yes' })
  assert.deepEqual(seen({ XDG_STATE_HOME: '/mine' }), { KEPT: 'yes', XDG_STATE_HOME: '/mine' })
  assert.deepEqual(seen(BACKEND), { KEPT: 'yes', ...BACKEND })
})

test('what runs then is the program itself, in the same process, with exactly its own arguments', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'without=')), odd = join(dir, 'pro=gram')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(odd, '#!/bin/sh\nprintf "%s\\n" "$#" "$@"\n'); chmodSync(odd, 0o755)
  const args = ['', 'two words', '-u', 'A=1', '--', '$HOME']
  // Also from a path `env` would take for a variable.
  const [file, ...rest] = without(NAMES, [odd, ...args])
  assert.equal(spawnSync(file, rest, { encoding: 'utf8' }).stdout, ['6', ...args, ''].join('\n'))

  const [first, ...more] = without(NAMES, ['/bin/sleep', '30']), child = spawn(first, more, { env: BACKEND, stdio: 'ignore' })
  t.after(() => child.kill('SIGKILL'))
  // ps -o comm= gives the full path on macOS, but only the program name on Linux.
  const sleepName = process.platform === 'darwin' ? '/bin/sleep' : 'sleep'
  let name = null
  for (let i = 0; i < 100 && name !== sleepName; i++) {
    name = (await processes()).find(p => p.pid === child.pid)?.name
    if (name !== sleepName) await new Promise(yes => setTimeout(yes, 20))
  }
  assert.strictEqual(name, sleepName)
  assert.throws(() => without(NAMES, ['/not/there']), { code: 'ENOENT' })
})

test('the command is told as it was asked for, never as env', async () => {
  const shell = [SHELL_HERE, '-l'], odd = ['/bin/a=b/zsh'], name = basename(SHELL_HERE)
  for (const argv of [shell, ['/bin/sh', '-c', 'exec "$0" "$@"', '/bin/ls']]) {
    assert.deepEqual(asked(without(NAMES, argv)), argv); assert.equal(asked(argv), argv)
  }
  assert.deepEqual(asked(['/usr/bin/env', '-u', NAMES[0], '/bin/sh', '-c', 'exec "$0" "$@"', ...odd]), odd)
  for (const other of [null, undefined, [], ['/usr/bin/env'], ['/usr/bin/env', '-u', 'THEIRS', 'x'], ['/usr/bin/env', '-u', NAMES[0]]]) assert.equal(asked(other), other)

  // A record of the backend's: at its prompt, then with a program in front, then in the moment before env has become the shell.
  const inspect = front => open({ core: { call: async () => ({ address: 't1', created_ms: 1, state: 'live', pid: 7, labels: { murcott_dispatch: 's' },
    argv: without(NAMES, shell), foreground: { pid: 7, cwd: '/', ...front } }) } }).inspect({ address: 't1', created: 1, label: 's' })
  const rest = await inspect({ name, argv: ['-' + name] }), work = await inspect({ pid: 9, name: 'node', argv: ['node'] })
  const early = await inspect({ name: 'env', argv: without(NAMES, shell) })
  assert.deepEqual([rest.argv, holdsWork(rest, null), holdsWork(work, null), holdsWork(early, null)], [shell, false, true, false])
  assert.deepEqual([early.foreground.name, early.foreground.argv], [name, shell])
})
