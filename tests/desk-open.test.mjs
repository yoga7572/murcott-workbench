import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createOpener, kindOf, registerDeskRpc } from '../core/desk/open.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { assemble } from '../core/rpc/assemble.mjs'
import { STUCK, until } from './patience.mjs'

function place(t) {
  const root = realpathSync(mkdtempSync('/tmp/mdo-')), log = join(root, 'log')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const program = (name, text = '') => {
    const path = join(root, name)
    writeFileSync(path, `#!/bin/sh\nprintf '%s|' '${name}' "$@" >> '${log}'\necho >> '${log}'\nenv | grep -c '^MURCOTT_' >> '${log}.env'\n${text || ':'}\n`)
    chmodSync(path, 0o755)
    return path
  }
  const said = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []
  const file = (name, text = 'x', mode = 0o644) => { const p = join(root, name); writeFileSync(p, text); chmodSync(p, mode); return p }
  const opener = (env = {}) => createOpener({ settleMs: STUCK, open: program('open'), env: { PATH: root + ':/usr/bin:/bin', MURCOTT_HOST_TOKEN: 't', ...env } })
  return { root, program, said, file, opener, log }
}

test('Finder shows the item itself, and what is not there is told apart from what would not open', async t => {
  const { opener, file, said, root } = place(t), it = opener(), path = file("a b'c.txt")
  assert.deepEqual(await it.reveal(path), { ok: true })
  assert.deepEqual(said(), [`open|-R|${path}|`])
  assert.deepEqual(await it.reveal(join(root, 'gone')), { ok: false, reason: 'not-found' })
  assert.deepEqual(await it.reveal('a.txt'), { ok: false, reason: 'not-absolute' })
  assert.deepEqual(await it.reveal(undefined), { ok: false, reason: 'not-absolute' })
  const broken = createOpener({ open: '/usr/bin/false', env: {} })
  assert.deepEqual(await broken.reveal(path), { ok: false, reason: 'launch-failed' })
  assert.deepEqual(await createOpener({ open: join(root, 'none'), env: {} }).reveal(path), { ok: false, reason: 'launch-failed' })
})

test('an editor by name, by path, and as a line with arguments; the path is one word and our token stays here', async t => {
  const { opener, file, said, program, root, log } = place(t), it = opener(), path = file("a 'b'; touch pwned.txt")
  program('ed1'); program('my editor')
  assert.deepEqual(await it.editor({ path, command: 'ed1' }), { ok: true })
  assert.deepEqual(await it.editor({ path, command: join(root, 'my editor') }), { ok: true })
  assert.deepEqual(await it.editor({ path, command: 'ed1 --wait "x y"' }), { ok: true })
  assert.deepEqual(said(), [`ed1|${path}|`, `my editor|${path}|`, `ed1|--wait|x y|${path}|`])
  assert.deepEqual(new Set(readFileSync(log + '.env', 'utf8').trim().split('\n')), new Set(['0']))
})

test('an editor that is not installed, or fails at once, is not called opened', async t => {
  const { opener, file, program } = place(t), it = opener(), path = file('a.txt')
  program('fails', 'exit 3')
  for (const command of ['no-such-editor-here', 'fails', 'no-such-editor-here --wait', '/no/such/editor'])
    assert.deepEqual(await it.editor({ path, command }), { ok: false, reason: 'launch-failed' }, command)
  assert.deepEqual(await it.editor({ path: path + 'x', command: 'fails' }), { ok: false, reason: 'not-found' })
})

test('an editor that stays open counts as opened and is not waited for', async t => {
  const { root, file, program } = place(t), path = file('a.txt')
  program('stays', `echo $$ > '${root}/pid'; exec sleep 30`)
  const it = createOpener({ open: '/usr/bin/true', env: { PATH: root + ':/usr/bin:/bin' }, settleMs: 300 })
  assert.deepEqual(await it.editor({ path, command: 'stays' }), { ok: true })
  await until(() => existsSync(join(root, 'pid')), 'the editor to start')
  const pid = Number(readFileSync(join(root, 'pid'), 'utf8')); process.kill(pid, 0); process.kill(pid, 'SIGKILL')
})

test('nothing that would run is handed to the system: it is shown in Finder, or as text', async t => {
  const { opener, file, said, root } = place(t), it = opener()
  mkdirSync(join(root, 'folder')); mkdirSync(join(root, 'Some.app'))
  assert.equal(kindOf(file('a.md')), 'open'); assert.equal(kindOf(join(root, 'folder')), 'open')
  assert.equal(kindOf(join(root, 'Some.app')), 'reveal'); assert.equal(kindOf(file('a.zip')), 'reveal')
  for (const name of ['a.command', 'a.sh', 'a.py', 'a.terminal', 'a.js']) assert.equal(kindOf(file(name)), 'text', name)
  assert.equal(kindOf(file('plain', '#!/bin/sh\n', 0o755)), 'text'); assert.equal(kindOf(file('b.txt', '#!/bin/sh\n', 0o755)), 'text')
  assert.equal(kindOf(file('bin', Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0]), 0o755)), 'reveal')
  symlinkSync(join(root, 'a.command'), join(root, 'nice.md')); assert.equal(kindOf(join(root, 'nice.md')), 'text', 'by where the link goes')
  assert.equal(await it.file(join(root, 'a.md')), 'opened')
  assert.equal(await it.file(join(root, 'Some.app')), 'revealed')
  assert.equal(await it.file(join(root, 'a.command')), 'open-in-editor')
  assert.equal(await it.file(join(root, 'gone')), 'failed')
  assert.deepEqual(said(), [`open|${join(root, 'a.md')}|`, `open|-R|${join(root, 'Some.app')}|`])
})

test('a hidden window (a test run) leaves the front app in front', async t => {
  const { opener, file, said } = place(t), path = file('a.txt')
  await opener({ MURCOTT_WINDOW_HIDDEN: '1' }).reveal(path)
  assert.deepEqual(said(), [`open|-g|-R|${path}|`])
})

test('the page asks through the host, and a real host has the methods', async t => {
  const { opener, file, root } = place(t), path = file('a.txt')
  const ask = async (host, method, params) => {
    const out = []
    await host.connection({ sendText: s => out.push(JSON.parse(s)), sendBinary() {} }).onText(JSON.stringify({ id: '1', method, params }))
    return out[0]
  }
  const host = createRpcHost(); registerDeskRpc(host, opener())
  assert.deepEqual((await ask(host, 'desk.reveal', { path })).result, { ok: true })
  assert.equal((await ask(host, 'desk.openFile', { path })).result, 'opened')
  assert.deepEqual((await ask(host, 'desk.exists', { paths: [path, path + 'x', 3] })).result, [true, false, false])
  assert.deepEqual((await ask(host, 'desk.reveal', null)).result, { ok: false, reason: 'not-absolute' })
  mkdirSync(join(root, 'state'))
  const real = createRpcHost(), parts = await assemble(real, { stateDir: join(root, 'state'), env: { PATH: process.env.PATH } })
  t.after(() => parts.close())
  const row = await ask(real, 'desk.openEditor', { path: join(root, 'gone'), command: 'x' })
  assert.deepEqual([row.result, row._meta.source], [{ ok: false, reason: 'not-found' }, 'real'])
})
