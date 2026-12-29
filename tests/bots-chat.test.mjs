import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, rmdirSync } from 'node:fs'
import { createBotChats } from '../core/bots/chats.mjs'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { chatWorld } from './bots-fixtures/chat.mjs'
import { fixture } from './bots-fixtures/catalog.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'

const kinds = tabs => tabs.map(t => t.type)
// The two sentences the page tests a host's words with before it shows them (bot-presentation.ts).
const shown = message => /^[A-Z][^\n]*\s[^\n]*[.!?]$/.test(message) && !/\b[a-z0-9]+_[a-z0-9_]+\b/.test(message) && !/this computer/i.test(message)

test('opening a bot starts its CLI in its own folder, once, and gives a chat tab beside the terminal', async t => {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' })
  assert.equal(bot.chatSessionId, null)
  const versions = []
  x.book.subscribe(x.where(bot), e => versions.push(kinds(e.tabs)))
  const [a, b] = await Promise.all([x.chats.open({ botId: bot.id }), x.chats.open({ botId: bot.id })])
  assert.deepEqual(a, b)
  assert.deepEqual(await x.chats.open({ botId: bot.id }), a)
  assert.equal(x.started.length, 1)
  assert.equal(x.started[0].cwd, x.bots.homes.pathOf(bot.folderWorkspaceId))
  const [chat, terminal] = x.tabs(bot), { sessionId } = a
  // Exactly the members the page's own type asks for, and the pin it would otherwise set itself.
  assert.deepEqual(chat, { type: 'agent-session', id: 'agent-session:' + sessionId, title: 'Ada', sessionId, agent: 'claude', isActive: true, isPinned: true })
  assert.deepEqual([terminal.type, terminal.launchAgent, terminal.isActive], ['terminal', 'claude', false])
  // Both in one change: never the one without the other.
  assert.deepEqual(versions, [[], ['agent-session', 'terminal']])
  assert.equal(x.bots.list()[0].chatSessionId, sessionId)
  assert.ok(x.bots.list()[0].updatedAt > bot.updatedAt)
  assert.deepEqual([x.chats.seatOf(sessionId), x.chats.sessionOf(terminal.parentTabId)], [terminal.parentTabId, sessionId])
  assert.deepEqual([x.chats.seatOf('other'), x.chats.sessionOf('other')], [null, null])
  assert.deepEqual(x.agents.seats.seats().map(s => s.id), [terminal.parentTabId], 'the chat tab is not a seat')
})

test('the same session after a restart, a closed chat tab, and a closed terminal', async t => {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' })
  const { sessionId } = await x.chats.open({ botId: bot.id }), seat = x.chats.seatOf(sessionId)
  await x.restart()
  assert.deepEqual(kinds(x.tabs(bot)), ['agent-session', 'terminal'])
  assert.deepEqual(await x.chats.open({ botId: bot.id }), { sessionId })
  assert.equal(x.started.length, 1)

  // Closing the chat leaves the CLI alone; opening the bot shows the chat again over the same seat.
  await x.book.closeTab({ ...x.where(bot), tabId: 'agent-session:' + sessionId })
  assert.deepEqual([kinds(x.tabs(bot)), x.live.size], [['terminal'], 1])
  assert.equal(x.chats.seatOf(sessionId), seat)
  await x.restart()
  assert.deepEqual(kinds(x.tabs(bot)), ['terminal'])
  await x.chats.open({ botId: bot.id })
  assert.deepEqual([kinds(x.tabs(bot)), x.started.length], [['agent-session', 'terminal'], 1])

  // Closing the terminal ends the CLI and leaves the chat to read; opening the bot starts a new one,
  // also when the driver has not yet seen the old one end.
  await x.book.closeTab({ ...x.where(bot), tabId: seat })
  assert.deepEqual([kinds(x.tabs(bot)), x.live.size], [['agent-session'], 0])
  assert.deepEqual(await x.chats.open({ botId: bot.id }), { sessionId })
  const next = x.chats.seatOf(sessionId)
  assert.notEqual(next, seat)
  assert.deepEqual([x.chats.sessionOf(next), x.chats.sessionOf(seat)], [sessionId, null])
  assert.deepEqual([kinds(x.tabs(bot)), x.started.length], [['agent-session', 'terminal'], 2])
})

test('opened from the page with its CLI gone: the new terminal takes the place of the old one', async t => {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' })
  const { sessionId } = await x.chats.open({ botId: bot.id }), seat = x.chats.seatOf(sessionId)
  const { tab: shell } = await x.book.createTerminal({ ...x.where(bot), title: 'mine' })
  const [handle] = x.live.keys(), terminals = () => x.tabs(bot).filter(t => t.type === 'terminal').map(t => t.parentTabId)
  x.live.delete(handle); await x.round()
  assert.deepEqual(terminals(), [seat, shell.parentTabId])
  // The page asks from several places at once.
  await Promise.all([x.chats.open({ botId: bot.id }), x.chats.open({ botId: bot.id })])
  const next = x.chats.seatOf(sessionId)
  assert.notEqual(next, seat)
  assert.deepEqual(terminals(), [next, shell.parentTabId], 'no dead tab is left, and it stands where the old one stood')
  assert.equal(x.started.length, 3)
})

test('opened from the page with a program of the person\'s in the old terminal: that tab stays', async t => {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' })
  const { sessionId } = await x.chats.open({ botId: bot.id }), seat = x.chats.seatOf(sessionId), [handle] = x.live.keys()
  const spec = x.live.get(handle)
  x.live.delete(handle); await x.round(); x.live.set(handle, spec)
  x.facts.set(handle, { pid: 70, argv: ['/bin/zsh', '-l'], foreground: { pid: 80, name: 'node', argv: ['node', 'server.js'] } })
  x.processes = [{ pid: 70, ppid: 1, pgid: 70, name: '/bin/zsh' }, { pid: 80, ppid: 70, pgid: 80, name: 'node' }]
  assert.equal((await x.chats.open({ botId: bot.id })).sessionId, sessionId)
  assert.equal(x.live.has(handle), true)
  assert.deepEqual(x.tabs(bot).filter(t => t.type === 'terminal').map(t => t.parentTabId), [seat, x.chats.seatOf(sessionId)])
})

test('the session layer can ask whether the CLI of a chat is there, and start it again', async t => {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' })
  const { sessionId } = await x.chats.open({ botId: bot.id }), seat = x.chats.seatOf(sessionId), chat = x.chats.chatOf(sessionId)
  assert.equal(chat.live(), true)
  assert.equal(x.chats.chatOf('a room member'), null)
  x.agents.seats.enqueue(seat, 'never sent')
  x.live.clear(); await x.round()
  assert.deepEqual([chat.live(), x.tabs(bot).length], [false, 2], 'ended by itself: its tab is still in the book')
  await chat.reopen()
  assert.deepEqual([chat.live(), x.chats.seatOf(sessionId) === seat], [true, false])
  assert.deepEqual(x.agents.seats.outbox(seat).map(r => r.status), ['cancelled'])
  x.chats.delete({ botId: bot.id })
  assert.equal(x.chats.chatOf(sessionId), null)
})

test('no CLI, no folder, no backend, no such bot: a reason the page can show, and never a session id', async t => {
  const x = await chatWorld(t), w = ownerWire(); t.after(w.close)
  registerBotsRpc(w.host, x.bots, { chats: x.chats })
  const bot = x.bots.create({ name: 'Ada', agent: 'codex' })
  const before = x.bots.list()
  let r = await w.send('bots.chat.open', { botId: bot.id })
  assert.equal(r.error.code, 'invalid_argument')
  assert.deepEqual(r.error.data, { cliMissing: 'codex' })
  assert.match(r.error.message, /codex CLI is not installed/); assert.ok(shown(r.error.message))
  assert.deepEqual([x.tabs(bot), x.bots.list()], [[], before])
  x.installed = { codex: '/opt/codex' }
  assert.equal(typeof (await w.ok('bots.chat.open', { botId: bot.id })).sessionId, 'string')

  const lost = x.bots.create({ name: 'Lost' })
  rmdirSync(x.bots.homes.pathOf(lost.folderWorkspaceId))
  r = await w.send('bots.chat.open', { botId: lost.id })
  assert.equal(r.error.code, 'invalid_argument'); assert.ok(shown(r.error.message))
  assert.equal(x.started.length, 1)

  const bare = createBotChats({ bots: x.bots, book: null, driver: null })
  await assert.rejects(bare.open({ botId: bot.id }), e => e.code === 'invalid_argument' && shown(e.message))
  assert.equal((await w.send('bots.chat.open', { botId: 'missing' })).error.code, 'bot_not_found')
  assert.equal((await w.send('bots.chat.open', {})).error.code, 'invalid_params')
})

test('a new name reaches both tabs\' watchers; deleting the bot takes its chat and keeps its folder', async t => {
  const x = await chatWorld(t), w = ownerWire(); t.after(w.close)
  registerBotsRpc(w.host, x.bots, { chats: x.chats })
  const bot = x.bots.create({ name: 'Ada' }), folder = x.bots.homes.pathOf(bot.folderWorkspaceId)
  const { sessionId } = await w.ok('bots.chat.open', { botId: bot.id }), seat = x.chats.seatOf(sessionId)
  const titles = []
  x.book.subscribe(x.where(bot), e => titles.push(e.tabs[0]?.title))
  await w.ok('bots.update', { botId: bot.id, updates: { name: 'Bea' } })
  assert.deepEqual(titles, ['Ada', 'Bea'])
  await w.ok('bots.delete', { botId: bot.id })
  assert.ok(existsSync(folder), 'empty, and still there')
  assert.deepEqual(kinds(x.tabs(bot)), ['terminal'])
  assert.deepEqual([x.chats.seatOf(sessionId), x.chats.sessionOf(seat)], [null, null])
})

test('a bot deleted while its CLI starts leaves no tab and no terminal', async t => {
  const x = await chatWorld(t), bot = x.bots.create({ name: 'Ada' })
  let go; x.held = new Promise(done => { go = done })
  const opened = x.chats.open({ botId: bot.id })
  await new Promise(setImmediate)
  x.chats.delete({ botId: bot.id })
  go()
  await assert.rejects(opened, { code: 'bot_not_found' })
  assert.deepEqual([x.tabs(bot), x.live.size], [[], 0])
})

test('what the host does not have is answered in the shapes the page reads', async t => {
  const w = ownerWire(); t.after(w.close)
  const bots = fixture(t).open(); registerBotsRpc(w.host, bots)
  const { id: botId } = bots.create({ name: 'Ada', agent: 'codex' })
  const off = error => ({ ok: false, error })
  for (const [name, params, answer] of [
    ['bots.chatTree', { botId }, { chats: [], workspaceChats: {} }],
    ['bots.activity', { botId }, { activity: { workers: [], inProgress: [], completed: [], automations: [], waits: [] } }],
    ['bots.items.owner.list', { botId, summary: true, needsYouOnly: true }, { items: [], counts: {}, seenEventId: '' }],
    ['bots.tools.list', { botId }, { agent: 'codex', own: [], inherited: [] }],
    ['bots.items.owner.opened', { botId }, { seenEventId: '' }],
    ['bots.chats.own', { botIds: [botId] }, { chats: {} }],
    ['bots.upNext.unseen', undefined, { unseen: {} }],
    ['pairedServerAsks.list', {}, { cards: [] }],
    ['pairedServerAsks.servers', {}, { servers: [] }],
    ['agentSession.restartResumable', undefined, { sessions: [], failed: [] }],
    ['agentSession.restartLaunchSettled', { until: 'taken' }, { sessions: [] }],
    ['agentSession.restartLaunchSettled', {}, { continuedSessionIds: [] }],
    ['bots.access.list', undefined, { ok: true, value: [] }],
    ['bots.slack.state', { botId }, { ok: true, value: { state: 'not_created' } }],
    ['bots.linear.state', undefined, off('linear_off')], ['bots.github.state', undefined, off('github_off')],
    ['bots.telegram.state', undefined, off('telegram_off')], ['bots.lark.state', undefined, off('lark_off')],
    ['bots.discord.state', undefined, off('discord_off')],
    ['bots.composio.status', { botId }, { key: 'none', limit: null, added: false }]
  ]) assert.deepEqual(await w.ok(name, params), answer, name)
  assert.equal((await w.send('bots.tools.list', { botId: 'missing' })).error.code, 'bot_not_found')
})

test('the model, effort and permission mode picked for a new bot are what its CLI is started with', async t => {
  const x = await chatWorld(t)
  const bot = x.bots.create({ name: 'Ada', agent: 'claude', launch: { model: 'opus', options: { effort: 'xhigh' } }, permissionMode: 'accept-edits' })
  await x.chats.open({ botId: bot.id })
  assert.match(x.started[0].argv.join(' '), /--model opus --effort xhigh --permission-mode acceptEdits/)
  const plain = x.bots.create({ name: 'Bob' })
  await x.chats.open({ botId: plain.id })
  assert.doesNotMatch(x.started[1].argv.join(' '), /--model|--effort|--permission-mode/, 'nothing picked: the settings of the person')
})

test('a saved model leaves the open seat alone and reaches only the next launch after reopen', async t => {
  const x = await chatWorld(t)
  const bot = x.bots.create({ name: 'Ada', launch: { model: 'opus', options: { effort: 'medium' } }, permissionMode: 'ask' })
  const botId = bot.id, { sessionId } = await x.chats.open({ botId }), seat = x.chats.seatOf(sessionId)
  const w = ownerWire(); t.after(w.close)
  registerBotsRpc(w.host, x.bots, { chats: x.chats })
  const { bot: saved } = await w.ok('bots.update', { botId, updates: { setupEdit: { model: 'sonnet' } } })
  assert.deepEqual(saved.launch, { model: 'sonnet', options: { effort: 'medium' } })
  assert.equal(Object.hasOwn(saved, 'setupEdit'), false)
  await x.restart()
  assert.deepEqual(x.bots.list()[0], saved)
  await x.chats.open({ botId })
  assert.equal(x.chats.seatOf(sessionId), seat)
  assert.equal(x.started.length, 1)
  assert.match(x.started[0].argv.join(' '), /--model opus --effort medium/)
  assert.deepEqual(x.typed, [])
  await x.book.closeTab({ ...x.where(bot), tabId: seat })
  assert.deepEqual(await x.chats.open({ botId }), { sessionId })
  assert.equal(x.started.length, 2)
  assert.match(x.started[1].argv.join(' '), /--model sonnet --effort medium --permission-mode default/)
  assert.deepEqual(x.typed, [])
})
