// "Take messages again" on a real tab book, seat driver and journal: it looks into the terminal before it
// believes that the CLI is still there, and takes no program of the person's away. Terminals are pretended.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bodyHash, createSessions, message } from '../core/session/journal.mjs'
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
  const spool = join(x.dir, 'agent', 'spool'), seat = x.chats.seatOf(sessionId), [handle] = x.live.keys(), time = { ahead: 0 }
  let n = 0
  mkdirSync(spool, { recursive: true })
  const hook = async (name, fields = {}) => {
    writeFileSync(join(spool, String(++n).padStart(6, '0') + '.json'), JSON.stringify({ seat: x.chats.seatOf(sessionId), at: Date.now(),
      event: { session_id: conversation, hook_event_name: name, ...fields } }))
    x.timer.ring(500); await until(() => x.timer.lengths().includes(500))
  }
  const sessions = createSessions({ db: join(x.dir, 'session.db'), driver: x.agents.seats, seatOf: x.chats.seatOf, sessionOf: x.chats.sessionOf,
    chatOf: x.chats.chatOf, describeSession: () => ({ workspaceId: 'w', agent: 'claude' }), clock: () => Date.now() + time.ahead })
  t.after(() => sessions.close())
  // As core/rpc/assemble.mjs joins them: the side lists and the right panel read the tab.
  x.agents.failures(sessions.stopOf); x.agents.startsAgain(sessions.startsAgain)
  sessions.subscribeStatus({}, ({ type, session }) => { if (type === 'status') x.agents.look(x.chats.seatOf(session.sessionId)) })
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
  return { x, bot, sessionId, sessions, seat, handle, hook, page, row, terminals, time,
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
  // The pause is over and nothing more to press; that the CLI is on its way is said until the first card goes.
  assert.notEqual(w.now(), w.seat); assert.deepEqual([w.x.typed, w.x.agents.seats.seat(w.now()).pause, w.page().queuePause], [[], null, { reason: 'error', restarting: true }])
  w.x.processes = [shell, cli]
  await w.hook('SessionStart', { source: 'resume' }); await looks(w)
  assert.deepEqual([w.x.typed, cards(w)], [['first'], ['second']]); assert.equal(w.row().body.seatStop.held, undefined, 'one press was enough')
})
test('"Resume" where the CLI cannot be started: nothing is sent, the reason is given, the cards wait', async t => {
  const w = await failed(t, 'first'), found = w.x.installed
  w.x.processes = [shell]; w.x.installed = {}; await w.x.agents.refresh()
  const no = await resume(w)
  assert.deepEqual([no.ok, no.refusal.code], [false, 'agent_session_owner_restart_failed']); assert.ok(no.refusal.message)
  await looks(w); assert.deepEqual([w.x.typed, cards(w), w.page().queuePause], [[], ['first'], { reason: 'error', cliGone: true }])
  w.x.installed = found; assert.deepEqual((await resume(w)).value, { resumed: true })
})
const pauses = (w, t) => { const all = []; t.after(w.sessions.subscribe({ sessionId: w.sessionId }, f => { if (f.type === 'batch') all.push(f.queuePause) })); return all }
test('from the press of "Resume" until the first card is typed the chat is told that the CLI is being started', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]
  assert.deepEqual(w.page().queuePause, { reason: 'error' })
  let open; w.x.held = new Promise(r => { open = r })
  const pressed = resume(w), restarting = { reason: 'error', restarting: true }
  await until(() => w.page().queuePause?.restarting); const heard = pauses(w, t)
  assert.deepEqual([w.x.started.length, w.page().queuePause], [1, restarting], 'before there is a terminal')
  open(); assert.deepEqual((await pressed).value, { resumed: true }); w.x.processes = [shell, cli]
  await looks(w); assert.deepEqual([w.page().queuePause, w.x.typed], [restarting, []], 'while the CLI has not reported its start')
  await w.hook('SessionStart', { source: 'resume' }); await looks(w)
  assert.deepEqual([w.x.typed, w.page().queuePause], [['first'], null]); assert.equal(heard.includes(undefined), false)
  assert.deepEqual(heard.filter((p, i) => JSON.stringify(p) !== JSON.stringify(heard[i - 1])), [restarting, null], 'and nothing else in between')
})
// What the row in the project's area and the right panel say: the words of every tab of the bot that has a CLI.
const rows = w => w.x.tabs(w.bot).filter(t => t.type === 'terminal').map(t => t.agentStatus?.mainAgent ? 'failed' : t.agentStatus?.state).filter(Boolean)
test('from the press of "Resume" until the first card is in the terminal, the tab says at every moment that it works', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]
  await looks(w); assert.deepEqual(rows(w), ['failed'])
  let open; w.x.held = new Promise(r => { open = r })
  const pressed = resume(w); await until(() => w.page().queuePause?.restarting)
  const heard = []; t.after(w.x.book.subscribe(w.x.where(w.bot), () => heard.push(rows(w).join())))
  assert.deepEqual(rows(w), ['working'], 'before there is a terminal')
  open(); await pressed; w.x.processes = [shell, cli]
  await looks(w); assert.deepEqual([rows(w), w.x.typed], [['working'], []], 'while the CLI has not reported its start')
  await w.hook('SessionStart', { source: 'resume' }); await looks(w)
  assert.deepEqual([rows(w), w.x.typed], [['working'], ['first']])
  assert.deepEqual([...new Set(heard)], ['working'], 'and nothing else in between')
  await w.hook('UserPromptSubmit', { prompt: 'first', prompt_id: 'q' }); await w.hook('Stop', { prompt_id: 'q', last_assistant_message: 'ok' })
  assert.deepEqual(rows(w), ['done'])
})
test('a CLI that could not be started again, or that never reports, is not said to work for good', async t => {
  const w = await failed(t, 'first'), found = w.x.installed
  w.x.processes = [shell]; w.x.installed = {}; await w.x.agents.refresh()
  assert.equal((await resume(w)).ok, false); assert.deepEqual(rows(w), ['failed'])
  w.x.installed = found; await resume(w); w.x.processes = [shell, cli]; assert.deepEqual(rows(w), ['working'])
  w.time.ahead = 31_000; await until(() => !rows(w).includes('working'))
  assert.deepEqual(waitsAt(w), ['cli-start-unreported'])
})
test('a CLI that was started again and ended before the first card: no longer on its way, the reason is given', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]
  assert.deepEqual((await resume(w)).value, { resumed: true }); assert.equal(w.page().queuePause.restarting, true)
  w.x.live.delete([...w.x.live.keys()].at(-1)); await looks(w)
  assert.deepEqual([w.x.typed, cards(w), w.page().queuePause], [[], ['first'], { reason: 'ended', cliGone: true }])
})
test('a CLI that was started again and asks for something in its terminal is not said to be starting', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]; await resume(w)
  w.x.facts.set([...w.x.live.keys()].at(-1), { status: 'blocked', idle: false }); await looks(w)
  assert.equal(w.page().queuePause, null); assert.ok(w.page().items.some(r => r.body.terminalTabId === w.now()), 'its own row leads to that tab')
})
const waitsAt = w => w.page().items.filter(r => r.body.terminalTabId === w.now()).map(r => r.body.presentation)
test('a CLI that was started again and is at work before the first card is typed is no longer said to be starting', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]; await resume(w); w.x.processes = [shell, cli]
  // Up, but its terminal is not at rest yet; and then the person is quicker, in the terminal tab.
  const at = [...w.x.live.keys()].at(-1); w.x.facts.set(at, { status: 'working', idle: false })
  await w.hook('SessionStart', { source: 'resume' }); assert.deepEqual([w.x.typed, w.page().queuePause], [[], { reason: 'error', restarting: true }])
  await w.hook('UserPromptSubmit', { prompt: 'typed there', prompt_id: 'own' }); await looks(w)
  assert.deepEqual([w.x.typed, cards(w), w.page().queuePause, waitsAt(w)], [[], ['first'], null, []])
  w.x.facts.delete(at); await w.hook('Stop', { prompt_id: 'own', last_assistant_message: 'ok' }); await looks(w)
  assert.deepEqual([w.x.typed, cards(w)], [['first'], []], 'its turn comes as always')
})
test('a CLI that was started again and never reports it: after a while the chat stops saying so and leads to its terminal', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]; await resume(w); w.x.processes = [shell, cli]
  const heard = pauses(w, t), restarting = { reason: 'error', restarting: true }
  w.time.ahead = 29_000; await looks(w); w.sessions.sync(); assert.deepEqual([w.page().queuePause, waitsAt(w)], [restarting, []])
  // Nothing happens at the seat, and an open page is told all the same.
  w.time.ahead = 31_000; await until(() => heard.at(-1) === null)
  assert.deepEqual([w.page().queuePause, waitsAt(w), w.x.typed, cards(w)], [null, ['cli-start-unreported'], [], ['first']])
  await looks(w); assert.deepEqual([w.page().queuePause, waitsAt(w)], [null, ['cli-start-unreported']], 'it stays')
  // The backend sees after all that it asks for something: one row, in the words for that.
  const at = [...w.x.live.keys()].at(-1)
  w.x.facts.set(at, { status: 'blocked', idle: false }); await looks(w); assert.deepEqual(waitsAt(w), [undefined])
  w.x.facts.delete(at); await w.hook('SessionStart', { source: 'resume' }); await looks(w)
  assert.deepEqual([w.x.typed, cards(w), w.page().queuePause, waitsAt(w)], [['first'], [], null, []])
})
test('a CLI that reports its start late: the row that led to its terminal goes, and the first card is typed', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]; await resume(w); w.x.processes = [shell, cli]
  w.time.ahead = 31_000; w.sessions.sync(); assert.deepEqual(waitsAt(w), ['cli-start-unreported'])
  await w.hook('SessionStart', { source: 'resume' }); await looks(w)
  assert.deepEqual([w.x.typed, w.page().queuePause, waitsAt(w)], [['first'], null, []])
})
test('with more cards behind the first, the CLI is no longer said to be starting once the first is typed', async t => {
  const w = await failed(t, 'first'); assert.equal((await w.sessions.send(sendRequest(w.sessionId, 'second', w.page().fence, 'second'))).ok, true)
  w.x.processes = [shell]; await resume(w); w.x.processes = [shell, cli]; assert.equal(w.page().queuePause.restarting, true)
  await w.hook('SessionStart', { source: 'resume' }); await looks(w)
  assert.deepEqual([w.x.typed, cards(w), w.page().queuePause], [['first'], ['second'], null])
})
test('while somebody changes the first card, a CLI that is up is not said to be starting', async t => {
  const w = await failed(t, 'first'); w.x.processes = [shell]; await resume(w); w.x.processes = [shell, cli]
  const edit = action => w.sessions.queuedMessageEditHold({ sessionId: w.sessionId, messageId: 'first', editId: 'e', action,
    expectedBodyFingerprint: bodyHash(w.sessionId, message('user', 'first')) })
  assert.equal(edit('acquire').status, 'held'); assert.equal(w.page().queuePause.restarting, true, 'it is not up yet')
  await w.hook('SessionStart', { source: 'resume' }); await looks(w)
  assert.deepEqual([w.x.typed, cards(w), w.page().queuePause], [[], ['first'], null])
  edit('release'); await looks(w); assert.deepEqual(w.x.typed, ['first'])
})
test('a CLI that has not reported its start yet is not said to be gone while the cards wait', async t => {
  const w = await failed(t, 'first'), seats = w.x.agents.seats
  // The terminal that is opened next shows the shell alone, as it does before the CLI is up.
  w.x.processes = [shell]; w.x.facts.set('t2@1002', front(70, LINE)); assert.deepEqual(await w.press(), { ok: true })
  assert.ok(w.x.live.has('t2@1002')); await looks(w); await looks(w)
  assert.deepEqual([seats.cliLeft(w.now()), w.page().queuePause], [false, { reason: 'error' }])
  // Seen there and gone again, it is.
  await w.hook('SessionStart', { source: 'resume' }); await until(async () => { await looks(w); return seats.cliLeft(w.now()) })
})
test('"Resume" at the same seat forgets that its CLI was not seen there', async t => {
  const w = await failed(t, 'first'), seats = w.x.agents.seats; w.x.processes = [shell]
  await until(async () => { await looks(w); return seats.cliLeft(w.seat) })
  w.x.processes = [shell, cli]; seats.resume(w.seat); assert.equal(seats.cliLeft(w.seat), false)
})
test('the CLI was killed while cards wait: the chat is told, beside the reason it had; the seat is left as it is', async t => {
  const w = await failed(t, 'first'); await looks(w); assert.deepEqual(w.page().queuePause, { reason: 'error' })
  const before = w.x.agents.seats.seat(w.seat), heard = pauses(w, t); w.x.processes = [shell]
  await until(async () => { await looks(w); return heard.at(-1)?.cliGone })
  assert.deepEqual(heard.at(-1), { reason: 'error', cliGone: true }); assert.deepEqual(w.x.agents.seats.seat(w.seat), before)
  assert.deepEqual([w.x.started.length, w.x.typed, cards(w), w.row().body.seatStop.held], [1, [], ['first'], true])
  // Nobody can tell any more: then it is not said.
  w.x.processes = null; await until(async () => { await looks(w); return !heard.at(-1).cliGone })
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
