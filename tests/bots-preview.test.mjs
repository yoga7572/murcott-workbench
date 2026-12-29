import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chatWorld } from './bots-fixtures/chat.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { sendRequest } from './session-fixtures/harness.mjs'
import { createSessions } from '../core/session/journal.mjs'

async function preview(t) {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' })
  const journal = () => createSessions({
    db: join(x.dir, 'journal.db'), driver: x.agents.seats, seatOf: x.chats.seatOf,
    sessionOf: x.chats.sessionOf, chatOf: x.chats.chatOf, permissionOf: x.chats.permissionOf
  })
  let sessions = journal()
  const w = ownerWire()
  registerBotsRpc(w.host, x.bots, {chats:x.chats})
  const view = () => w.ok('bots.chat.view', {botId: bot.id})
  const {sessionId} = await view()
  const page = () => sessions.history({sessionId, direction:'tail'}).page
  t.after(() => { sessions.close(); w.close() })
  return { x, bot, w, sessionId, view, page,
    get s() { return sessions },
    reopen() { sessions.close(); sessions = journal() } }
}

test('opening an empty local Home, reading it and changing settings launches nothing', async t => {
  const p = await preview(t), {x, bot, sessionId} = p
  assert.deepEqual(x.tabs(bot).map(tab => tab.type), ['agent-session'])
  assert.equal(x.bots.list()[0].chatSessionId, sessionId)
  assert.equal(x.chats.seatOf(sessionId), null)
  assert.deepEqual(await p.view(), {sessionId})
  assert.equal(p.s.handoffStatus({sessionId}).owner, 'native')
  const {fence, items} = p.page()
  assert.deepEqual(items, [])
  assert.ok(fence > 0)
  assert.equal(p.page().fence, fence)
  x.chats.update({botId:bot.id,updates:{setupEdit:{model:'sonnet'}}})
  assert.equal(p.s.options({sessionId}).current.reportedModel, undefined)
  p.reopen()
  const next = p.page().fence
  assert.notEqual(next, fence)
  assert.equal((await p.s.send(sendRequest(sessionId,'old',fence,'hello'))).ok,false)
  assert.equal((await p.s.send(sendRequest(sessionId,'slash',next,'/model'))).ok,false)
  assert.equal((await p.s.send(sendRequest(sessionId,'empty',next,'  '))).ok,false)
  assert.equal(x.started.length, 0)
  assert.equal((await p.w.send('bots.chat.view',{botId:bot.id, seatId:'elsewhere'})).error.code,'invalid_params')
  assert.throws(() => p.s.history({sessionId:'somebody-else',direction:'tail'}))
})

test('a validated first message and its retry start one seat and bind one queued message', async t => {
  const p = await preview(t), {x, bot, sessionId} = p
  const frames = [], off = p.s.subscribe({sessionId}, f => frames.push(f))
  t.after(off)
  const before = p.page().fence
  const req = sendRequest(sessionId,'first',before,'First hello')
  const answers = await Promise.all([p.s.send(req),p.s.send(req)])
  assert.deepEqual(answers.map(a => [a.ok,a.replayed]), [[true,false],[true,true]])
  const seat = x.chats.seatOf(sessionId)
  assert.ok(seat)
  assert.equal(x.started.length, 1)
  assert.equal(x.started[0].cwd,x.bots.homes.pathOf(bot.folderWorkspaceId))
  assert.deepEqual(x.agents.seats.outbox(seat).map(row => row.body),['First hello'])
  assert.notEqual(before, p.page().fence)
  assert.equal(frames.at(-1).fence, p.page().fence)
  assert.deepEqual(await p.view(), {sessionId})
  assert.equal(x.chats.seatOf(sessionId),seat)
  assert.equal(x.started.length, 1)
  assert.equal(x.tabs(bot).filter(tab => tab.type === 'agent-session').length,1)
})

test('explicit terminal start and later inspection keep the same seat without a prompt', async t => {
  const p = await preview(t), {x, bot, sessionId} = p
  x.installed = {}
  await x.agents.refresh()
  const answer = await p.s.send(sendRequest(sessionId,'first',p.page().fence,'First hello'))
  assert.equal(answer.ok,false)
  assert.equal(x.started.length, 0)
  assert.equal(p.page().submissions.length,0)
  x.installed = { claude:'/opt/claude' }
  assert.deepEqual(await p.w.ok('bots.chat.open',{botId:bot.id}),{sessionId})
  await p.view()
  assert.equal(x.started.length, 1)
  assert.deepEqual(x.agents.seats.outbox(x.chats.seatOf(sessionId)),[])
})
