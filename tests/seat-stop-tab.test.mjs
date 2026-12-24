// How a bot's last turn failed, from the hook through the chat to the bot's tab, which the side lists read:
// on a real tab book, seat driver and journal, joined as core/rpc/assemble.mjs joins them. Terminals are pretended.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createSessions } from '../core/session/journal.mjs'
import { chatWorld } from './bots-fixtures/chat.mjs'
import { failures } from './session-fixtures/failures.mjs'
import { transcript } from './session-fixtures/transcript.mjs'
import { until } from './patience.mjs'

const conversation = '11111111-2222-4333-8444-555555555555'

// One that is still to come, in the seconds the CLI writes.
const RESETS = Math.floor(Date.now() / 1000) + 3600, limits = { ...failures.usage.line.quotaLimits, resetsAt: RESETS }
const usage = { ...failures.usage, line: { ...failures.usage.line, quotaLimits: limits, apiErrorParams: { rate_limit_info: limits } } }

async function chatting(t) {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' }), file = transcript(t, conversation), spool = join(x.dir, 'agent', 'spool')
  let sessions, n = 0
  const connect = () => {
    sessions = createSessions({ db: join(x.dir, 'session.db'), driver: x.agents.seats, seatOf: x.chats.seatOf, sessionOf: x.chats.sessionOf,
      chatOf: x.chats.chatOf, describeSession: () => ({ workspaceId: 'w', agent: 'claude' }) })
    x.agents.failures(sessions.stopOf)
    sessions.subscribeStatus({}, ({ type, session }) => { if (type === 'status') x.agents.look(x.chats.seatOf(session.sessionId)) })
    sessions.sync()
  }
  connect(); t.after(() => sessions.close())
  mkdirSync(spool, { recursive: true }); file.start()
  const { sessionId } = await x.chats.open({ botId: bot.id }); sessions.sync()
  const hook = async (name, fields = {}) => {
    writeFileSync(join(spool, String(++n).padStart(6, '0') + '.json'), JSON.stringify({ seat: x.chats.seatOf(sessionId), at: Date.now(),
      event: { session_id: conversation, transcript_path: file.path, hook_event_name: name, ...fields } }))
    x.timer.ring(500); await until(() => x.timer.lengths().includes(500))
  }
  const row = () => sessions.history({ sessionId, direction: 'tail' }).page.items.findLast(r => r.body.seatStop)
  await hook('SessionStart', { source: 'startup' })
  return { x, hook, row, tab: () => x.tabs(bot).find(tab => tab.type === 'terminal')?.agentStatus,
    // `written`: the CLI also put its line into the conversation's file, where the numbers are.
    async fails(failure, written) {
      await hook('UserPromptSubmit', { prompt_id: 'p', prompt: 'go' }); file.user(Date.now(), 'p', 'go')
      if (written) file.fail(Date.now(), failure.text, failure.line)
      await hook('StopFailure', { prompt_id: 'p', ...failure.hook })
      await until(() => { sessions.sync(); return !!row() })
    },
    press: () => sessions.takeAgain({ sessionId, itemId: row().itemId }),
    // The Mac was started again: no terminal is left, and the person opens the chat.
    async again() {
      sessions.close(); x.stop(); x.live.clear(); await x.start(); connect()
      await x.chats.open({ botId: bot.id }); sessions.sync()
    } }
}

test('when a usage limit resets: the number in the CLI\'s own file reaches the tab, a time in its sentence does not', async t => {
  const a = await chatting(t); await a.fails(usage, true)
  assert.equal(a.row().body.seatStop.resetsAt, RESETS * 1000)
  assert.deepEqual(a.tab().mainAgent.failure, { error: 'rate_limit', held: true, usageLimit: { resetsAt: RESETS * 1000 } })
  const b = await chatting(t); await b.fails(usage, false)
  assert.match(b.row().body.seatStop.reason, /reset/); assert.equal(b.row().body.seatStop.resetsAt, undefined)
  assert.deepEqual(b.tab().mainAgent.failure.usageLimit, {})
})
test('the terminals and the window were opened again: the tab still says that the turn failed, until the person sees to it', async t => {
  const a = await chatting(t); await a.fails(failures.idle, true); await a.again()
  const failed = () => [a.row().body.seatStop.held, a.tab().state, a.tab().mainAgent?.failure.error, a.tab().sessionBoundary]
  assert.deepEqual(failed(), [true, 'done', 'timeout', undefined])
  await a.hook('SessionStart', { source: 'resume' }); assert.deepEqual(failed(), [true, 'done', 'timeout', undefined])
  await a.again(); await a.hook('SessionStart', { source: 'resume' }); assert.deepEqual(failed(), [true, 'done', 'timeout', undefined], 'and a second time')
  assert.deepEqual(await a.press(), { ok: true }); assert.deepEqual(failed(), [undefined, 'done', undefined, true])
  assert.equal(a.tab().lastAssistantMessage, undefined)
})
