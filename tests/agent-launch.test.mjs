// How a CLI is started: what the person picked, which conversation it goes on with, and what happens
// when it cannot.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { command } from '../core/agent/cli.mjs'
import { launchOptions } from '../core/agent/options.mjs'
import { until } from './patience.mjs'
import { world } from './agent-fixtures/world.mjs'

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222', C = '33333333-3333-4333-8333-333333333333'
const ask = { worktree: 'id:r::/w', agent: 'claude' }

test('what was picked becomes arguments; what cannot be done is refused in words the page shows', () => {
  const none = { args: [], settings: {} }
  assert.deepEqual(launchOptions('claude'), none)
  assert.deepEqual(launchOptions('codex'), none)
  assert.deepEqual(launchOptions('claude', { launch: { model: 'claude-opus-5-6[1m]', options: { effort: 'max', fastMode: 'false' } }, permissionMode: 'full-access' }),
    { args: ['--model', 'claude-opus-5-6[1m]', '--effort', 'max', '--permission-mode', 'bypassPermissions'], settings: { fastMode: false } })
  for (const [mode, name] of [['ask', 'default'], ['accept-edits', 'acceptEdits'], ['auto', 'auto']])
    assert.deepEqual(launchOptions('claude', { permissionMode: mode }).args, ['--permission-mode', name])
  // The page shows the host's words only when they are one plain sentence (bot-presentation.ts).
  for (const [agent, picked] of [['claude', { launch: { model: '--resume' } }], ['claude', { launch: { model: 'a b' } }],
    ['claude', { launch: { options: { effort: 'ultra' } } }], ['claude', { launch: { options: { interactionMode: 'plan' } } }], ['codex', { launch: { model: 'x' } }]])
    assert.throws(() => launchOptions(agent, picked), { code: 'invalid_argument', message: /^[A-Z][^\n]*\s[^\n]*\.$/ })
})

async function seats(t, options) {
  const x = await world(t, options)
  return { x, async open(start) {
    const { tab } = await x.tabs.createTerminal(ask, { start }), id = tab.parentTabId, { argv, env } = x.created.at(-1)
    return { id, argv, env, resume: argv[0] === '/bin/sh' ? argv[4] : null, close: () => x.tabs.closeTab({ worktree: ask.worktree, tabId: id }),
      hook: (name, session, fields) => x.hook(id, name, { session_id: session, ...fields }) }
  } }
}

test('the last conversation that had a turn is gone on with', async t => {
  const { x, open } = await seats(t), file = join(x.root, 'talk.jsonl'), talk = { transcript_path: file }
  writeFileSync(file, '')
  const one = await open()
  one.hook('SessionStart', A, { source: 'startup', ...talk }); one.hook('UserPromptSubmit', A, { prompt_id: 'p', prompt: 'x', ...talk })
  await x.round(); await one.close()
  const two = await open({ after: one.id })
  assert.equal(two.resume, A)
  // Closed before its CLI began, and then begun without a word: still the same one.
  await two.close()
  const three = await open({ after: two.id })
  assert.equal(three.resume, A)
  three.hook('SessionStart', A, { source: 'resume', ...talk }); await x.round(); await three.close()
  const four = await open({ after: three.id })
  assert.equal(four.resume, A)
  // It ended of itself instead of beginning: the same is not tried again.
  writeFileSync(four.env.MURCOTT_BEGAN + '.over', ''); await four.close()
  assert.equal((await open({ after: four.id })).resume, null)
  // The CLI no longer keeps it.
  rmSync(file)
  assert.equal((await open({ after: one.id })).resume, null)
  assert.equal((await open({ after: 'nobody' })).resume, null)
  assert.equal((await open()).resume, null)
})

test('a conversation the person cleared is not gone back to, also when nothing was said since', async t => {
  const { x, open } = await seats(t), file = join(x.root, 'talk.jsonl'), talk = { transcript_path: file }
  writeFileSync(file, '')
  const one = await open()
  one.hook('SessionStart', A, { source: 'startup', ...talk }); one.hook('UserPromptSubmit', A, { prompt_id: 'p', prompt: 'x', ...talk })
  one.hook('SessionStart', B, { source: 'clear', ...talk }); await x.round(); await one.close()
  const two = await open({ after: one.id })
  assert.equal(two.resume, null)
  two.hook('SessionStart', C, { source: 'startup', ...talk }); two.hook('UserPromptSubmit', C, { prompt_id: 'q', prompt: 'y', ...talk })
  await x.round(); await two.close()
  assert.equal((await open({ after: two.id })).resume, C)
})

test('a CLI that stops at a question instead of going on is ended once; one that waits for the person is not', async t => {
  const killed = [], { x, open } = await seats(t, { agents: { beginMs: 9000, kill: (...a) => killed.push(a) }, front: { pid: 7 } })
  const file = join(x.root, 'talk.jsonl'); writeFileSync(file, '')
  const one = await open(), talk = { transcript_path: file, prompt_id: 'p', prompt: 'x' }
  one.hook('SessionStart', A, { source: 'startup' }); one.hook('UserPromptSubmit', A, talk); await x.round(); await one.close()
  const two = await open({ after: one.id }), late = () => x.timer.ring(9000), waits = () => until(() => x.timer.lengths().includes(9000))
  writeFileSync(two.env.MURCOTT_BEGAN + '.try', '')
  x.status = 'blocked'; late(); await waits(); assert.deepEqual(killed, [])
  x.status = 'idle'; late(); await until(() => killed.length)
  assert.deepEqual(killed, [[-7, 'SIGTERM']]); assert.equal(existsSync(two.env.MURCOTT_BEGAN + '.stop'), true)
  assert.equal(x.timer.lengths().includes(9000), false)
  await two.close(); assert.equal(existsSync(two.env.MURCOTT_BEGAN + '.stop'), false)
  // One that began is left alone.
  const three = await open({ after: one.id }), before = x.inspected.length
  three.hook('SessionStart', A, { source: 'resume' }); await x.round()
  late(); await until(() => !x.timer.lengths().includes(9000)); assert.equal(killed.length, 1)
  assert.ok(x.inspected.length >= before)
})

test('the line starts a new conversation only when the old one was not taken up', t => {
  const root = mkdtempSync(join(tmpdir(), 'agent-line-')), began = join(root, 'began')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cli = join(root, 'claude')
  const run = (how, body, env = {}) => {
    for (const f of ['log', 'began', 'began.try', 'began.stop']) rmSync(join(root, f), { force: true })
    writeFileSync(cli, `#!/bin/sh\nfor a; do printf '[%s]' "$a" >> '${root}/log'; done; echo >> '${root}/log'\n[ "$1" = --resume ] || exit 0\n${body}\n`); chmodSync(cli, 0o755)
    const [file, ...args] = command('claude', how, { resume: A, args: ['--', 'a "b" $(c)\n; d'] })
    const { status } = spawnSync(file, args, { env: { HOME: root, PATH: root + ':/usr/bin:/bin', MURCOTT_BEGAN: began, ...env } })
    return [readFileSync(join(root, 'log'), 'utf8').split('[--resume]').length - 1, readFileSync(join(root, 'log'), 'utf8').includes('\n[--][a "b" $(c)\n; d]'), status]
  }
  writeFileSync(join(root, '.bash_profile'), `PATH='${root}':$PATH\n`)
  for (const how of [cli, { shell: '/bin/bash' }]) {
    assert.deepEqual(run(how, 'exit 1'), [1, true, 0])
    assert.deepEqual(run(how, 'exit 0'), [1, false, 0], 'the person left it')
    assert.deepEqual(run(how, `: > '${began}'; exit 3`), [1, false, 3], 'it had begun')
    assert.deepEqual(run(how, `: > '${began}.stop'; exit 0`), [1, true, 0], 'the host ended it')
  }
})

test('a shell that says nothing is told as that, not as a missing CLI', async t => {
  const { x, open } = await seats(t)
  x.installed = Promise.reject(Object.assign(Error('Your shell did not finish starting within 10 seconds.'), { code: 'shell_silent' }))
  x.installed.catch(() => {}); await x.agents.refresh()
  await assert.rejects(open(), { code: 'agent_lookup_failed', message: 'Your shell did not finish starting within 10 seconds. The claude CLI was not started.' })
})
