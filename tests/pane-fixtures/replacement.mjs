import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chatWorld } from '../bots-fixtures/chat.mjs'
import { createSessions } from '../../core/session/journal.mjs'
import { sendRequest } from '../session-fixtures/harness.mjs'

// The real bot, book, session journal and seat driver; only the CLI and terminals are doubles.
export async function replacementWorld(t) {
  const x = await chatWorld(t), bot = x.bots.create({name: 'Member'}), where = x.where(bot)
  const {sessionId} = await x.chats.open({botId: bot.id}), old = x.chats.seatOf(sessionId)
  const props = { customTitle: 'Build console', color: '#263aaf', viewMode: 'terminal', isPinned: true }
  x.book.setProps({ ...where, tabId: old, ...props })
  let n = 0, journal
  const openJournal = () => {
    journal = createSessions({ db: join(x.dir, 'messages.db'), driver: x.agents.seats, sessionOf: x.chats.sessionOf,
      seatOf: x.chats.seatOf, chatOf: x.chats.chatOf, clock: () => 1200, ids: () => 'version-' + ++n })
    journal.sync()
  }
  async function hook(name, fields = {}) {
    const spool = join(x.dir, 'agent', 'spool'); mkdirSync(spool, {recursive: true})
    writeFileSync(join(spool, String(++n).padStart(8,'0') + '.json'), JSON.stringify({seat: old, at: 1100 + n,
      event: { session_id: '11111111-2222-4333-8444-555555555555', hook_event_name: name, ...fields }}))
    await x.agents.seats.tick(); journal?.sync()
  }
  openJournal(); t.after(() => journal.close())
  const page = () => journal.history({sessionId, direction: 'tail'}).page
  return { x, where, bot, sessionId, old, props, hook, page,
    async restart() { journal.close(); x.live.clear(); await x.restart(); openJournal() },
    async say() {
      const sent = await journal.send(sendRequest(sessionId, 'one', page().fence, 'Check the result'))
      assert.equal(sent.ok, true, JSON.stringify(sent))
      assert.deepEqual(x.agents.seats.outbox(x.chats.seatOf(sessionId)).map(r => r.body), ['Check the result'])
    },
    takeAgain: itemId => journal.takeAgain({sessionId, itemId}),
    async end() { x.live.clear(); await x.agents.seats.tick(); journal.sync() },
    tabs: () => x.tabs(bot).filter(v => v.type === 'terminal'),
    verify() {
      const next = x.chats.seatOf(sessionId), row = x.tabs(bot).find(v => v.parentTabId === next)
      assert.notEqual(next, old); assert.ok(row)
      for (const [k,v] of Object.entries(props)) assert.equal(row[k], v, k)
      assert.ok(!x.tabs(bot).some(v => v.parentTabId === old)); assert.equal(row.launchAgent, 'claude')
      return next
    } }
}
