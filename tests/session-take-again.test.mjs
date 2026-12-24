// "Take messages again" on a real tab book, seat driver and journal: it looks into the terminal before it
// believes that the CLI is still there, and takes no program of the person's away. Terminals are pretended.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSessions } from '../core/session/journal.mjs'
import { journalSchemas as schema, mutation } from '../core/session/lib/session-lib.generated.mjs'
import { chatWorld } from './bots-fixtures/chat.mjs'
import { sendRequest } from './session-fixtures/harness.mjs'
import { until } from './patience.mjs'

const conversation = '11111111-2222-4333-8444-555555555555'
const LINE = ['/bin/zsh', '-ilc', 'claude "$@"', 'claude', '']
const shell = { pid: 70, ppid: 1, pgid: 70, name: '/bin/zsh' }, cli = { pid: 71, ppid: 70, pgid: 70, name: 'claude' }
// The terminal of an agent: the shell that was started, and who holds the keyboard.
const front = (pid, argv) => ({ pid: 70, argv: LINE, foreground: { pid, name: argv[0], argv } })

// A bot whose turn has just failed, its row on the page, and the CLI still running.
async function failed(t, waiting = null) {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' }), { sessionId } = await x.chats.open({ botId: bot.id })
  const spool = join(x.dir, 'agent', 'spool'), seat = x.chats.seatOf(sessionId), [handle] = x.live.keys()
  let n = 0
  mkdirSync(spool, { recursive: true })
  const hook = async (name, fields = {}) => {
    writeFileSync(join(spool, String(++n).padStart(6, '0') + '.json'), JSON.stringify({ seat: x.chats.seatOf(sessionId), at: Date.now(),
      event: { session_id: conversation, hook_event_name: name, ...fields } }))
    x.timer.ring(500); await until(() => x.timer.lengths().includes(500))
  }
  const sessions = createSessions({ db: join(x.dir, 'session.db'), driver: x.agents.seats, seatOf: x.chats.seatOf, sessionOf: x.chats.sessionOf,
    chatOf: x.chats.chatOf, describeSession: () => ({ workspaceId: 'w', agent: 'claude' }) })
  t.after(() => sessions.close())
  x.facts.set(handle, front(70, LINE)); x.processes = [shell, cli]
  await hook('SessionStart'); await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'p' })
  const page = () => sessions.history({ sessionId, direction: 'tail' }).page
  if (waiting) assert.equal((await sessions.send(sendRequest(sessionId, waiting, page().fence, waiting))).ok, true)
  await hook('StopFailure', { prompt_id: 'p', error: 'server_error', last_assistant_message: 'API Error: 500' })
  // Without a conversation file the reason is waited for a moment; what the hook said is then enough.
  const row = () => page().items.findLast(r => r.body.seatStop)
  await until(() => { sessions.sync(); return !!row() })
  assert.equal(row().body.seatStop.held, true)
  const terminals = () => x.tabs(bot).filter(t => t.type === 'terminal').map(t => t.parentTabId)
  return { x, bot, sessionId, sessions, seat, handle, hook, page, row, terminals,
    press: () => sessions.takeAgain({ sessionId, itemId: row().itemId }), now: () => x.chats.seatOf(sessionId) }
}

test('the CLI is there: the seat takes messages again, and nothing is started or closed', async t => {
  const w = await failed(t)
  assert.deepEqual(await w.press(), { ok: true })
  assert.deepEqual([w.x.started.length, w.now(), w.terminals(), w.row().body.seatStop.held], [1, w.seat, [w.seat], undefined])
})
for (const [what, facts, processes] of [
  ['the shell that started it is all that is left', front(70, LINE), [shell]],
  ['the shell it was started from waits for a command', front(75, ['-zsh']), [shell, { pid: 75, ppid: 70, pgid: 75, name: '-zsh' }]],
  ['the terminal itself is over', { alive: false }, []]
]) test('the CLI was killed and said nothing, and ' + what + ': it is started again', async t => {
  const w = await failed(t)
  w.x.facts.set(w.handle, facts); w.x.processes = processes
  assert.deepEqual(await w.press(), { ok: true })
  assert.equal(w.x.started.length, 2, 'the CLI was started again'); assert.match(w.x.started[1].argv.join(' '), new RegExp(conversation))
  assert.notEqual(w.now(), w.seat); assert.deepEqual(w.terminals(), [w.now()])
  assert.deepEqual([w.row().body.seatStop.held, w.row().body.seatStop.oldTabKept], [undefined, undefined])
})
test('where nobody can tell, a CLI that may be there is not given a second one', async t => {
  const w = await failed(t)
  w.x.processes = null
  assert.deepEqual(await w.press(), { ok: true }); assert.deepEqual([w.x.started.length, w.terminals()], [1, [w.seat]])
})
test('a CLI that cannot be started again: said, the button stays, and works once it can', async t => {
  const w = await failed(t), found = w.x.installed
  w.x.processes = [shell]; w.x.installed = {}; await w.x.agents.refresh()
  assert.equal((await w.press()).refusal.code, 'agent_session_owner_restart_failed'); assert.equal(w.row().body.seatStop.held, true)
  w.x.installed = found
  assert.deepEqual(await w.press(), { ok: true }); assert.equal(w.x.started.length, 2)
})
const looks = async w => { for (let i = 0; i < 2; i++) { w.x.timer.ring(500); await until(() => w.x.timer.lengths().includes(500)) } }
const cards = w => w.page().queuedMessages.map(m => m.messageId)
let presses = 0
const resume = w => {
  const envelope = { sessionId: w.sessionId, clientOperationId: 'resume-' + ++presses, expectedRuntimeFence: w.page().fence,
    payloadFingerprint: mutation.structuredAgentSessionPayloadFingerprint({ method: 'agentSession.queuedMessagesResume', sessionId: w.sessionId, fields: {} }) }
  return w.sessions.queuedMessagesResume({ envelope })
}
test('"take messages again" leaves what waits a card, paused and not sent, whether the CLI is there or not', async t => {
  for (const there of [true, false]) {
    const w = await failed(t, 'still waiting')
    if (!there) w.x.processes = [shell]
    assert.deepEqual(await w.press(), { ok: true }); await looks(w)
    assert.deepEqual([w.x.started.length, w.x.typed, cards(w), w.page().queuePause], [there ? 1 : 2, [], ['still waiting'], { reason: 'error' }])
    assert.equal(w.page().submissions.some(r => r.clientMessageId === 'still waiting'), false)
  }
})
test('"Resume" with the CLI gone: started again once, on the same conversation, then the first card goes', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]
  assert.equal((await w.sessions.send(sendRequest(w.sessionId, 'second', w.page().fence, 'second'))).ok, true)
  assert.deepEqual((await resume(w)).value, { resumed: true })
  assert.equal(w.x.started.length, 2); assert.match(w.x.started[1].argv.join(' '), new RegExp(conversation))
  assert.notEqual(w.now(), w.seat); assert.deepEqual([w.x.typed, w.page().queuePause ?? null], [[], null])
  w.x.processes = [shell, cli]
  await w.hook('SessionStart', { source: 'resume' }); await looks(w)
  assert.deepEqual([w.x.typed, cards(w)], [['first'], ['second']]); assert.equal(w.row().body.seatStop.held, undefined, 'one press was enough')
})
test('"Resume" where the CLI cannot be started: nothing is sent, the reason is given, the cards wait', async t => {
  const w = await failed(t, 'first'), found = w.x.installed
  w.x.processes = [shell]; w.x.installed = {}; await w.x.agents.refresh()
  const no = await resume(w)
  assert.deepEqual([no.ok, no.refusal.code], [false, 'agent_session_owner_restart_failed']); assert.ok(no.refusal.message)
  await looks(w); assert.deepEqual([w.x.typed, cards(w), w.page().queuePause], [[], ['first'], { reason: 'error' }])
  w.x.installed = found; assert.deepEqual((await resume(w)).value, { resumed: true })
})
test('the terminal is over and its tab closed: the cards stay in the chat, say so, and can be changed', async t => {
  const w = await failed(t, 'first')
  await w.sessions.takeAgain({ sessionId: w.sessionId, itemId: w.row().itemId })
  w.x.live.delete(w.handle); await looks(w); await w.x.agents.left(w.seat); w.sessions.sync()
  assert.deepEqual([cards(w), w.x.typed], [['first'], []]); assert.ok(w.page().queuePause)
  assert.deepEqual((await resume(w)).value, { resumed: true }); assert.equal(w.x.started.length, 2)
  await w.hook('SessionStart', { source: 'resume' }); await looks(w); assert.deepEqual(w.x.typed, ['first'])
})
const server = { pid: 80, ppid: 70, pgid: 80, name: 'node' }, OLD_TAB = /終端分頁還有程式在跑/
test('the CLI is gone and the person runs something in its terminal: that tab stays, and the row says why', async t => {
  const w = await failed(t)
  w.x.facts.set(w.handle, front(80, ['node', 'server.js'])); w.x.processes = [shell, server]
  assert.deepEqual(await w.press(), { ok: true })
  assert.deepEqual([w.x.started.length, w.x.live.has(w.handle), w.terminals()], [2, true, [w.seat, w.now()]], 'the new tab stands beside the old one')
  const { body } = w.row()
  assert.deepEqual([body.seatStop.oldTabKept, body.seatStop.held], [true, undefined]); assert.match(body.text, OLD_TAB)
  assert.ok(schema.AgentJournalRenderItemSchema.safeParse(w.row()).success && schema.isAdmissibleAgentJournalItemBody(body))
})
test('so it does for something that runs in a pane split off beside the CLI', async t => {
  const w = await failed(t), pane = w.x.tabs(w.bot).find(t => t.type === 'terminal').terminal
  await w.x.book.split({ terminal: pane, direction: 'vertical' })
  const split = [...w.x.live.keys()].at(-1)
  w.x.facts.set(w.handle, { alive: false }); w.x.facts.set(split, { pid: 90, argv: ['/bin/zsh', '-l'], foreground: { pid: 91, name: 'node', argv: ['node', 'server.js'] } })
  assert.deepEqual(await w.press(), { ok: true })
  assert.equal(w.x.live.has(split), true); assert.equal(w.row().body.seatStop.oldTabKept, true)
})
test('where the backend does not say what runs, the old tab is closed as before', async t => {
  const w = await failed(t)
  await w.hook('SessionEnd', { reason: 'other' })
  w.x.facts.delete(w.handle); w.x.processes = null
  assert.deepEqual(await w.press(), { ok: true })
  assert.deepEqual([w.terminals(), w.row().body.seatStop.oldTabKept], [[w.now()], undefined])
})

test('the CLI is gone and the person just says the next thing: the new terminal takes the old one\'s place too', async t => {
  const w = await failed(t)
  await w.hook('SessionEnd', { reason: 'other' })
  w.x.facts.set(w.handle, { alive: false }); w.x.processes = []
  assert.equal((await w.sessions.send(sendRequest(w.sessionId, 'next', w.page().fence, 'next'))).ok, true)
  assert.deepEqual([w.x.started.length, w.terminals()], [2, [w.now()]]); assert.notEqual(w.now(), w.seat)
  assert.deepEqual(w.x.book.list(w.x.where(w.bot)).retiredTerminalSurfaces.map(r => r.parentTabId), [w.seat])
})
test('but not where a program of the person\'s runs in the old one', async t => {
  const w = await failed(t)
  await w.hook('SessionEnd', { reason: 'other' })
  w.x.facts.set(w.handle, front(80, ['node', 'server.js'])); w.x.processes = [shell, server]
  assert.equal((await w.sessions.send(sendRequest(w.sessionId, 'next', w.page().fence, 'next'))).ok, true)
  assert.deepEqual([w.x.live.has(w.handle), w.terminals()], [true, [w.seat, w.now()]])
})
