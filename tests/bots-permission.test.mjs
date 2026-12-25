// The permission mode of a bot's own chat, changed while its CLI is there.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { until } from './patience.mjs'
import { chatWorld } from './bots-fixtures/chat.mjs'

const conversation = '11111111-2222-4333-8444-555555555555'
let n = 0
async function world(t) {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' })
  const { sessionId } = await x.chats.open({ botId: bot.id }), spool = join(x.dir, 'agent', 'spool')
  mkdirSync(spool, { recursive: true })
  const hook = async (name, fields = {}) => {
    writeFileSync(join(spool, String(++n).padStart(6, '0') + '.json'), JSON.stringify({ seat: x.chats.seatOf(sessionId), at: Date.now(),
      event: { session_id: conversation, hook_event_name: name, ...fields } }))
    // A CLI asked to go on with a conversation is watched as well, so there may be a second timer.
    x.timer.ring(500); await until(() => x.timer.lengths().includes(500))
  }
  return { x, bot, sessionId, hook, mode: () => x.chats.permissionOf(sessionId), flags: i => x.started.at(i).argv.join(' ') }
}

test('at rest: the CLI is started again in the mode that was picked, going on with the same conversation', async t => {
  const { x, sessionId, hook, mode, flags } = await world(t), seat = x.chats.seatOf(sessionId)
  assert.equal(mode().mode, null); assert.doesNotMatch(flags(0), /permission-mode/)
  await hook('SessionStart'); await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'p' }); await hook('Stop', { prompt_id: 'p' })
  await mode().change('accept-edits')
  assert.equal(x.started.length, 2); assert.match(flags(1), /--permission-mode acceptEdits/); assert.match(flags(1), new RegExp(conversation))
  assert.notEqual(x.chats.seatOf(sessionId), seat); assert.equal(mode().mode, 'accept-edits'); assert.equal(x.live.size, 1)
  await assert.rejects(mode().change('yolo'), { code: 'invalid_argument' }); assert.equal(mode().mode, 'accept-edits')
})
test('at work: nothing is ended until the turn is over, also when the host was restarted in between; own takes the flag away', async t => {
  const { x, sessionId, hook, mode, flags } = await world(t)
  await hook('SessionStart'); await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'p' })
  await mode().change('ask'); assert.equal(x.started.length, 1); assert.equal(mode().mode, 'ask')
  assert.equal(mode().waits, true, 'picked, and not yet what the CLI runs in')
  await x.restart(); assert.equal(x.started.length, 1)
  await hook('Stop', { prompt_id: 'p' }); await until(() => x.started.length === 2)
  assert.match(flags(1), /--permission-mode default/)
  await until(() => x.chats.chatOf(sessionId).live()); assert.equal(mode().waits, false)
  await hook('SessionStart'); await mode().change('own'); assert.equal(x.started.length, 3); assert.doesNotMatch(flags(2), /permission-mode/)
})
test('a CLI that cannot be found just now is no reason to end the one that runs', async t => {
  const { x, sessionId, hook, mode, flags } = await world(t), found = x.installed
  await hook('SessionStart'); x.installed = {}
  await assert.rejects(mode().change('ask'), { code: 'invalid_argument' })
  assert.equal(x.live.size, 1); assert.equal(x.started.length, 1); assert.equal(mode().mode, null, 'shown is what runs')
  assert.deepEqual(x.bots.chats.renewing(), [])
  await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'p' }); await mode().change('ask')
  await hook('Stop', { prompt_id: 'p' }); assert.equal(x.live.size, 1); assert.equal(mode().mode, 'ask')
  x.installed = found
  await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'q' }); await hook('Stop', { prompt_id: 'q' })
  await until(() => x.started.length === 2); assert.match(flags(1), /--permission-mode default/)
})
test('the host tells waiting requests that it is there, and that it has left', async t => {
  const { x } = await world(t), file = join(x.dir, 'agent', 'spool', 'host.pid')
  assert.equal(existsSync(file), true); x.agents.close(); assert.equal(existsSync(file), false)
})
test('the old terminal leaves its tab and is named as closed, so the page does not put it back; the chat is told once', async t => {
  const { x, bot, sessionId, hook, mode } = await world(t), seat = x.chats.seatOf(sessionId), told = x.renewed
  const terminals = () => x.tabs(bot).filter(t => t.type === 'terminal').map(t => t.parentTabId)
  await hook('SessionStart'); await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'p' }); await hook('Stop', { prompt_id: 'p' })
  await mode().change('accept-edits')
  const next = x.chats.seatOf(sessionId)
  assert.deepEqual(terminals(), [next]); assert.notEqual(next, seat)
  assert.deepEqual(x.book.list(x.where(bot)).retiredTerminalSurfaces.map(r => r.parentTabId), [seat])
  assert.deepEqual(told, [{ sessionId, seatId: next, mode: 'accept-edits' }])
  // Picked in the middle of a turn: said when it is done, not before.
  await hook('SessionStart'); await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'q' })
  await mode().change('own'); assert.equal(told.length, 1)
  await hook('Stop', { prompt_id: 'q' }); await until(() => told.length === 2)
  assert.deepEqual(told[1], { sessionId, seatId: x.chats.seatOf(sessionId), mode: null }); assert.equal(terminals().length, 1)
})
test('a CLI that is gone is started again in place: going on with the conversation, one terminal tab as before', async t => {
  const { x, bot, sessionId, hook, flags } = await world(t), seat = x.chats.seatOf(sessionId)
  const terminals = () => x.tabs(bot).filter(t => t.type === 'terminal').map(t => t.parentTabId)
  await hook('SessionStart'); await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'p' })
  await hook('StopFailure', { prompt_id: 'p', error: 'server_error' }); await hook('SessionEnd', { reason: 'other' })
  assert.equal(x.chats.chatOf(sessionId).live(), false)
  await x.chats.chatOf(sessionId).reopen()
  assert.equal(x.started.length, 2); assert.match(flags(1), new RegExp(conversation))
  assert.notEqual(x.chats.seatOf(sessionId), seat); assert.deepEqual(terminals(), [x.chats.seatOf(sessionId)])
})
test('what the agent left running in the background is not cut off: the mode waits for it, and says so', async t => {
  const { x, sessionId, hook, mode, flags } = await world(t), task = { id: 'b1', type: 'shell', status: 'running', description: 'Run the tests', command: 'secret' }
  await hook('SessionStart'); await hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'p' })
  assert.equal(mode().behind, false, 'the turn itself is still on')
  await hook('Stop', { prompt_id: 'p', background_tasks: [task] })
  await mode().change('ask')
  assert.equal(x.started.length, 1); assert.deepEqual([mode().waits, mode().behind, x.live.size], [true, true, 1])
  await x.restart(); assert.equal(x.started.length, 1); assert.equal(mode().behind, true)
  // It has ended: the CLI hears of it in a turn of its own.
  await hook('UserPromptSubmit', { prompt: '<task-notification>b1</task-notification>', prompt_id: 'q' })
  await hook('Stop', { prompt_id: 'q', background_tasks: [] }); await until(() => x.started.length === 2)
  assert.match(flags(1), /--permission-mode default/); await until(() => x.chats.chatOf(sessionId).live()); assert.deepEqual([mode().waits, mode().behind], [false, false])
})
