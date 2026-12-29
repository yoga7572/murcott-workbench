// The host as the page meets it: chats with a bot and with a room, over a real, disposable Core.
// The CLI is tests/agent-fixtures/fake-claude.mjs; nothing here starts the real one.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHAT_CAPABILITIES } from '../core/session/capabilities.mjs'
import { assemble } from '../core/rpc/assemble.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { STUCK, until } from './patience.mjs'
import { sendRequest } from './session-fixtures/harness.mjs'

const here = p => fileURLToPath(new URL(p, import.meta.url))
const core = process.env.MURCOTT_HERDR_CORE
const CHAT = CHAT_CAPABILITIES

async function page(env, stateDir, beginMs) {
  const host = createRpcHost(), parts = await assemble(host, { env, stateDir, beginMs }), waiting = new Map()
  const line = host.connection({ sendBinary() {}, sendText(text) { const m = JSON.parse(text); waiting.get(m.id)?.(m) } })
  let last = 0
  const send = (method, params, stream, fn) => { const id = String(++last); waiting.set(id, fn); void line.onText(JSON.stringify({ id, method, params, stream })) }
  const p = { parts,
    call: (method, params) => new Promise((yes, no) => send(method, params, false, m => m.ok ? yes(m.result) : no(Object.assign(Error(m.error.message), m.error)))),
    listen: (method, params, fn) => send(method, params, true, m => fn(m)),
    // One chat as the page keeps it: rows by their id, receipts by theirs, and the newest fence.
    chat(sessionId) {
      const c = { frames: [], rows: new Map(), receipts: new Map(), fence: 0,
        said: role => [...c.rows.values()].filter(b => b.kind === 'message' && b.role === role).map(b => b.blocks[0].text),
        turns: () => [...c.rows.values()].filter(b => b.kind === 'turn').map(b => b.state),
        say: (op, text) => p.call('agentSession.send', sendRequest(sessionId, op, c.fence, text)) }
      p.listen('agentSession.subscribe', { sessionId }, m => {
        c.frames.push(m.ok ? m.result?.type : m.error.code)
        const part = m.result?.page ?? m.result?.batch
        if (!part) return
        c.fence = m.result.fence
        for (const i of part.items) c.rows.set(i.itemId, i.body)
        for (const id of part.removedItemIds) c.rows.delete(id)
        for (const s of part.submissions) c.receipts.set(s.clientMessageId, s.dispatchState)
      })
      return c
    },
    close() { line.onClose(); return parts.close() } }
  return p
}

async function backend(t, { beginMs } = {}) {
  const crate = here('../shell/term'), built = process.env.MURCOTT_TERM_BIN || join(crate, 'target/debug/murcott-term')
  // cargo puts the file in place anew even when nothing changed, and other test files build it at the
  // same time: so it is only built when it is not there, and this test runs a copy of its own.
  if (!existsSync(built)) execFileSync('cargo', ['build', '--offline', '--quiet'], { cwd: crate, stdio: 'inherit' })
  const root = realpathSync(mkdtempSync('/tmp/mch-')) // short: the Core's socket lives in it
  for (const d of ['home', 'tmp', 'run', 'state', 'config', 'bin', 'host']) mkdirSync(join(root, d), { mode: 0o700 })
  const coreEnv = { HOME: root + '/home', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', SHELL: '/bin/sh', LANG: 'en_US.UTF-8', TMPDIR: root + '/tmp',
    HC_SESSION: 'c', XDG_RUNTIME_DIR: root + '/run', XDG_STATE_HOME: root + '/state', XDG_CONFIG_HOME: root + '/config' }
  const server = what => execFileSync(core, ['server', what], { env: coreEnv, cwd: root, stdio: 'ignore' })
  const x = { page: null, root, async open() { return x.page = await page(env, join(root, 'host'), beginMs) } }
  t.after(async () => { try { await x.page?.close() } finally { try { server('stop') } finally { rmSync(root, { recursive: true, force: true }) } } })
  const bridge = join(root, 'murcott-term')
  await until(() => { try { copyFileSync(built, bridge); return true } catch { return false } }, 'the bridge to be there')
  server('start')
  const script = (file, text) => { writeFileSync(join(root, file), '#!/bin/sh\n' + text); chmodSync(join(root, file), 0o755); return join(root, file) }
  copyFileSync(here('./agent-fixtures/fake-claude.mjs'), join(root, 'bin/fixture.mjs'))
  script('bin/claude', `exec '${process.execPath}' '${join(root, 'bin/fixture.mjs')}' "$@"\n`)
  // A real shell, in a home folder made here: `claude` is a function there, or an alias, as people have it.
  const zsh = existsSync('/bin/zsh')
  writeFileSync(join(root, 'home/.zshrc'), `echo welcome\nexport PATH="${root}/bin:$PATH"\nclaude() { FROM_PERSON=function command claude "$@"; }\n`)
  writeFileSync(join(root, 'home/.bash_profile'), `echo welcome\nexport PATH="${root}/bin:$PATH"\nalias claude='FROM_PERSON=alias claude'\n`)
  x.person = zsh ? 'function' : 'alias'
  const env = { PATH: coreEnv.PATH, HOME: coreEnv.HOME, SHELL: zsh ? '/bin/zsh' : '/bin/bash', MURCOTT_HOST_TOKEN: 'secret',
    MURCOTT_BOTS_HOME: join(root, 'mine/bots'),
    MURCOTT_CORE_SOCKET: join(root, 'run/herdr-core/c.sock'), MURCOTT_TERM: bridge }
  return x
}

test('real Core: a chat with a bot, across a host restart and a closed CLI tab', { skip: !core, timeout: STUCK }, async t => {
  const x = await backend(t, { beginMs: 3000 }); let p = await x.open()
  assert.deepEqual(CHAT.filter(c => p.parts.capabilities.includes(c)), CHAT)
  const { bot } = await p.call('bots.create', { name: 'Ada', agent: 'claude' }), where = { worktree: 'folder:' + bot.folderWorkspaceId }
  const { sessionId } = await p.call('bots.chat.open', { botId: bot.id })
  let c = p.chat(sessionId)
  await until(() => c.frames.length > 0)
  assert.equal(c.frames[0], 'snapshot')
  assert.equal((await c.say('one', 'hello')).ok, true)
  // The transcript may show a reply before Stop arrives on the hook stream.
  const answered = count => c.said('assistant').length === count && c.turns()[count - 1] === 'completed'
  await until(() => answered(1), 'the reply and Stop')
  assert.deepEqual([c.said('user'), c.said('assistant'), c.turns(), c.receipts.get('one')], [['hello'], ['收到'], ['completed'], 'accepted'])

  await p.close(); p = await x.open()
  assert.deepEqual(await p.call('bots.chat.open', { botId: bot.id }), { sessionId })
  c = p.chat(sessionId)
  await until(() => c.frames.length > 0)
  assert.deepEqual([c.said('user'), c.said('assistant'), c.turns()], [['hello'], ['收到'], ['completed']])

  // The person closes the CLI's tab and goes on writing in the chat.
  const terminals = async () => (await p.call('session.tabs.list', where)).tabs.filter(tab => tab.type === 'terminal').map(tab => tab.parentTabId)
  const [old] = await terminals()
  await p.call('session.tabs.close', { ...where, tabId: old })
  await until(() => p.parts.seats.seats().length === 0, 'the seat of the closed tab to be settled')
  assert.deepEqual(await terminals(), [])
  const before = c.fence, req = sendRequest(sessionId, 'two', before, 'still there?')
  const both = await Promise.all([p.call('agentSession.send', req), p.call('agentSession.send', req)])
  assert.deepEqual(both.map(r => r.ok), [true, true])
  const now = await terminals()
  assert.equal(now.length, 1); assert.notEqual(now[0], old)
  await until(() => answered(2), 'the reply and Stop of the new CLI')
  assert.deepEqual(c.said('assistant'), ['收到', '收到'])
  assert.deepEqual([c.said('user'), c.turns(), c.receipts.get('two')], [['hello', 'still there?'], ['completed', 'completed'], 'accepted'])
  assert.deepEqual([c.frames.includes('end'), c.fence === before], [false, false], 'the same subscription all along')
  assert.deepEqual(p.parts.seats.outbox(now[0]).map(r => [r.body, r.status]), [['still there?', 'answered']])
  assert.equal((await p.call('agentSession.handoffStatus', { sessionId })).owner, 'native')
  assert.deepEqual(await p.call('agentSession.release', { sessionId, holderId: 'h' }), { released: true })

  // Started through the person's own shell, in the place they chose, and gone on with, which adds no row.
  const starts = () => readFileSync(join(x.root, 'mine/bots/ada/starts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  const [one, two] = starts()
  assert.deepEqual([one.person, one.token, one.resume, two.resume], [x.person, null, null, one.session])
  assert.deepEqual([...c.rows.values()].filter(b => b.kind === 'status'), [])

  // The CLI cannot go on with it: a new conversation in the same terminal, the message sent once, and a row.
  for (const [n, trouble] of ['gone', 'menu'].entries()) {
    writeFileSync(join(x.root, 'mine/bots/ada/fake-resume'), trouble)
    const [tab] = await terminals(), known = starts().at(-1).session, words = 'after ' + trouble
    await p.call('session.tabs.close', { ...where, tabId: tab })
    await until(() => p.parts.seats.seats().length === 0, 'the seat of the closed tab to be settled')
    assert.equal((await c.say(trouble, words)).ok, true)
    await until(() => answered(3 + n), 'the reply and Stop of a new conversation after ' + trouble)
    const [tried, fresh] = starts().slice(-2)
    assert.deepEqual([tried.resume, fresh.resume, fresh.seat, fresh.session === known], [known, null, tried.seat, false])
    assert.deepEqual([c.said('user').at(-1), c.receipts.get(trouble)], [words, 'accepted'])
    assert.deepEqual([...c.rows.values()].filter(b => b.kind === 'status').map(b => b.text), Array(n + 1).fill('新的對話從這裡開始；CLI 不記得上面說過的內容。'))
  }
})

test('real Core: a member named in a room answers there, and its session can be read', { skip: !core, timeout: STUCK }, async t => {
  const x = await backend(t), p = await x.open(), ids = []
  for (const name of ['Aster', 'Birch'])
    ids.push((await p.call('bots.create', { name, agent: 'claude', launch: { model: 'opus', options: { effort: 'high', fastMode: 'true' } }, permissionMode: 'ask' })).bot.id)
  const { group } = await p.call('bots.groups.create', { name: 'Reading', botIds: ids }), where = { groupId: group.id }
  const members = async (extra = {}) => (await p.call('bots.groups.presence', { ...where, ...extra })).members
  assert.deepEqual((await members()).map(m => m.state), ['unstarted', 'unstarted'])
  await p.call('bots.groups.send', { ...where, revision: group.revision, messageId: randomUUID(), text: '@Birch please read' })
  let messages
  const turn = () => messages[0].turns[0]
  await until(async () => {
    ({ messages } = await p.call('bots.groups.read', where))
    return turn().outcome || turn().reply
  }, 'the turn to end')
  assert.deepEqual([messages[0].turns.length, turn().botId, turn().outcome, turn().reply], [1, ids[1], 'success', '收到'])
  const { page: read } = await p.call('agentSession.history', { sessionId: group.members[1].sessionId, direction: 'tail' })
  const rows = read.items.map(i => i.body)
  assert.match(rows.find(b => b.role === 'user').blocks[0].text, /please read/)
  assert.equal(rows.find(b => b.role === 'assistant').blocks[0].text, '收到')
  // Named again after its tab was closed, it goes on; what was picked for it is there both times.
  const here = { worktree: 'folder:' + group.folderWorkspaceId }
  const { tabs } = await p.call('session.tabs.list', here), revision = (await p.call('bots.groups.read', where)).group?.revision ?? group.revision
  const firstPresence = await members()
  assert.equal(firstPresence[0].state, 'unstarted')
  const tab = tabs.find(t => t.type === 'terminal')
  assert.deepEqual(firstPresence[1].target, { tabId: tab.parentTabId, leafId: tab.leafId, worktreeId: here.worktree })
  assert.equal(firstPresence[1].sessionId, group.members[1].sessionId)
  await p.call('session.tabs.close', { ...here, tabId: tabs.find(tab => tab.type === 'terminal').parentTabId })
  await until(() => p.parts.seats.seats().length === 0, 'the seat of the closed tab to be settled')
  assert.equal((await members())[1].target, undefined)
  await p.call('bots.groups.send', { ...where, revision, messageId: randomUUID(), text: '@Birch once more' })
  await until(async () => {
    ({ messages } = await p.call('bots.groups.read', where))
    return messages.length > 1 && messages.every(m => m.turns.every(x => x.outcome))
  }, 'the second turn to end')
  const replacement = (await members())[1]
  assert.ok(replacement.target && replacement.target.tabId !== firstPresence[1].target.tabId)
  const { threadId } = await p.call('bots.groups.newThread', where)
  assert.deepEqual((await members({threadId})).map(m => m.state), ['unstarted', 'unstarted'])
  assert.deepEqual((await members())[1].target, replacement.target)
  const [folder] = readdirSync(join(x.root, 'mine/bots')).filter(name => name.startsWith('group-'))
  const starts = readFileSync(join(x.root, 'mine/bots', folder, 'starts.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.deepEqual(starts.map(s => s.resume), [null, starts[0].session])
  for (const { args } of starts) {
    const from = args.indexOf('--settings')
    assert.deepEqual(args.slice(from + 2), ['--model', 'opus', '--effort', 'high', '--permission-mode', 'default'])
    assert.equal(JSON.parse(readFileSync(args[from + 1], 'utf8')).fastMode, true)
  }
  await assert.rejects(p.call('agentSession.history', { sessionId: group.members[0].sessionId, direction: 'tail' }), { code: 'agent_session_ownership_unknown' })
})

test('without a terminal backend a bot can be made and not opened, and chatting is not offered', async t => {
  const root = realpathSync(mkdtempSync('/tmp/mch-')), p = await page({}, root)
  t.after(async () => { await p.close(); rmSync(root, { recursive: true, force: true }) })
  assert.deepEqual(CHAT.filter(c => p.parts.capabilities.includes(c)), [])
  const { bot } = await p.call('bots.create', { name: 'Ada', agent: 'claude' })
  await assert.rejects(p.call('bots.chat.open', { botId: bot.id }), { code: 'invalid_argument', message: /no terminal backend/ })
  assert.deepEqual(await p.call('agentSession.restartResumable'), { sessions: [], failed: [] })
})

// Append to tests/rpc-chat.test.mjs. Interrupt only enumeration of pending turns,
// after committing the original message. Run the next host with the real store.
async function projectRecoveryCase(t, moved) {
  const { DatabaseSync } = await import('node:sqlite')
  const { renameSync } = await import('node:fs')
  const { store: { BotGroupStore } } = await import('../core/rooms/lib/rooms-lib.generated.mjs')
  const x = await backend(t)
  let p = await x.open()
  const project = join(x.root, "Owner's new project")
  mkdirSync(project)
  await p.call('repo.add', { path: project, kind: 'folder' })
  const ids = []
  for (const name of ['Aster', 'Birch'])
    ids.push((await p.call('bots.create', { name, agent: 'claude', permissionMode: 'ask' })).bot.id)
  const { group } = await p.call('bots.groups.create', { name: 'Reading', botIds: ids })
  const where = { groupId: group.id }
  const { choices } = await p.call('bots.groups.project', { ...where, choices: true })
  const key = choices.find(c => c.path === project).key
  const { revision } = await p.call('bots.groups.setProject', { ...where, revision: group.revision, key, rulings: true })
  const send = { ...where, revision, messageId: randomUUID(), text: '@Aster @Birch recover once' }
  const read = async () => (await p.call('bots.groups.read', where)).messages
  const rows = (file, sql) => {
    const db = new DatabaseSync(join(x.root, 'host', file), { readOnly: true })
    try { return db.prepare(sql).all() } finally { db.close() }
  }
  const pending = () => rows('rooms.sqlite', 'SELECT operation_id,context FROM bot_group_pending')
  const receipts = () => rows('room-seats.sqlite', 'SELECT * FROM room_submissions')
  const original = BotGroupStore.prototype.pending
  let deferred = 0
  try {
    BotGroupStore.prototype.pending = function() {
      const list = original.call(this)
      deferred += list.length
      return []
    }
    await p.call('bots.groups.send', send)
    await p.close()
    x.page = null
  } finally {
    BotGroupStore.prototype.pending = original
  }
  const due = pending()
  assert.equal(deferred, 2)
  assert.equal(due.length, 2)
  assert.deepEqual(receipts(), [])
  assert.ok(due.every(r => r.context.includes(JSON.stringify({ project, currentRulings: [] }))))
  t.diagnostic(JSON.stringify({ moved, priorHostPending: due.length, received: 0, projectSnapshot: true }))
  if (moved) {
    renameSync(project, project + ' before')
    mkdirSync(project)
  }
  p = await x.open()
  let turns
  await until(async () => {
    turns = (await read())[0].turns
    return turns.every(t => t.outcome || t.error)
  }, 'the two recovered turns to settle')
  const state = () => turns.map(t => t.failure?.code ?? t.outcome ?? t.error)
  t.diagnostic(JSON.stringify({ moved, afterRestart: state(), pending: pending().length, receipts: receipts().length }))
  assert.deepEqual(pending(), [])
  assert.deepEqual(state(), Array(2).fill(moved ? 'roomProjectChanged' : 'success'))
  if (moved) {
    assert.deepEqual(receipts(), [])
    assert.deepEqual(p.parts.seats.seats(), [])
    assert.equal((await p.call('bots.groups.project', { ...where, choices: false })).linked.available, false)
    return
  }
  assert.deepEqual(turns.map(t => t.reply), ['收到', '收到'])
  const inspect = async () => {
    assert.equal((await read()).length, 1)
    const admitted = receipts()
    assert.equal(admitted.length, 2)
    assert.equal(new Set(admitted.map(r => r.seatId)).size, 2)
    for (const { operation_id, context } of due) {
      const receipt = admitted.find(r => r.dedupeKey === operation_id)
      const out = p.parts.seats.outbox(receipt.seatId)
      assert.equal(out.length, 1)
      assert.equal(String(out[0].id), receipt.outboxId)
      assert.equal(out[0].status, 'answered')
      assert.ok(out[0].body.includes(context))
    }
    const mine = join(x.root, 'mine/bots')
    const folder = join(mine, readdirSync(mine).find(f => f.startsWith('group-')))
    const records = file => readFileSync(join(folder, file), 'utf8').trim().split('\n').map(JSON.parse)
    const starts = records('starts.jsonl')
    assert.equal(starts.length, 2)
    assert.equal(new Set(starts.map(r => r.session)).size, 2)
    const prompts = starts.map(({ args, session }) => {
      assert.ok(args.includes('--add-dir'))
      assert.equal(args[args.indexOf('--add-dir') + 1], project)
      const prompts = records(session + '.jsonl').filter(row => row.type === 'user')
      assert.equal(prompts.length, 1)
      return prompts[0].message.content
    })
    assert.equal(prompts[0], prompts[1])
    assert.ok(prompts[0].includes(due[0].context))
    assert.ok(prompts[0].endsWith(send.text))
    return admitted.map(row => row.outboxId).sort()
  }
  const first = await inspect()
  await p.close()
  x.page = null
  p = await x.open()
  await p.call('bots.groups.send', send)
  assert.deepEqual(await inspect(), first)
  assert.deepEqual(pending(), [])
  t.diagnostic(JSON.stringify({ secondRestart: true, sameMessageRetry: true, sameReceipts: true, activeSessions: 2,
    cliPromptsPerSession: 1, identicalSnapshot: true, addDirMatches: true }))
}

test('shared project recovery: two admissions after a host restart, no duplicate on retry',
  { skip: !core, timeout: STUCK }, t => projectRecoveryCase(t, false))
test('shared project recovery: a replaced folder prevents both admissions after a restart',
  { skip: !core, timeout: STUCK }, t => projectRecoveryCase(t, true))
