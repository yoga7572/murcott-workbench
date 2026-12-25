import test from 'node:test'
import assert from 'node:assert/strict'
import { typedCli } from '../core/terminal/running.mjs'

const shell = { pid: 10, ppid: 1, pgid: 10, name: '-zsh' }
const at = (pid, ...argv) => ({ alive: true, pid: 10, argv: ['/bin/zsh'], foreground: { pid, name: argv[0], argv } })

test('a CLI typed into a shell is named, whatever its process is called', () => {
  assert.equal(typedCli(at(20, 'claude'), [shell, { pid: 20, ppid: 10, pgid: 20, name: 'claude' }]), 'claude')
  assert.equal(typedCli(at(20, 'node', '/x/claude-code/cli.js'), [shell, { pid: 20, ppid: 10, pgid: 20, name: 'node' }]), 'claude')
  assert.equal(typedCli(at(20, 'node', '/x/bin/run.js'), [shell, { pid: 20, ppid: 10, pgid: 20, name: 'node' }, { pid: 21, ppid: 20, pgid: 20, name: '/x/codex' }]), 'codex')
})
test('another program is not taken for one', () => {
  assert.equal(typedCli(at(20, 'sleep', '9'), [shell, { pid: 20, ppid: 10, pgid: 20, name: 'sleep' }]), false)
  assert.equal(typedCli(at(10, 'sleep', '9'), [{ ...shell, name: 'sleep' }]), false)
})
test('what cannot be told is said as such', () => {
  assert.equal(typedCli(at(20, 'claude'), null), null)
  assert.equal(typedCli(at(10, 'node', 'x.js'), [{ ...shell, name: 'node' }]), null)
})
