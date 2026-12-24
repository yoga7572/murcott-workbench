import test from 'node:test'
import assert from 'node:assert/strict'
import * as lib from '../core/rooms/lib/rooms-lib.generated.mjs'

// The generated library is the room code the page was written against. These checks only prove it
// loads and stores on plain Node; behaviour belongs to the code it was built from.
test('room store keeps a room, an owner message and a member reply in memory', () => {
  const db = new lib.Database(':memory:')
  const store = new lib.store.BotGroupStore(db)
  const member = (botId, sessionId) => ({ botId, sessionId })
  store.put({ id: 'g1', name: 'room', hostId: 'local', revision: 1, folder: 'f', folderWorkspaceId: 'w',
    members: [member('a', 'bot-group-member-1'), member('b', 'bot-group-member-2')],
    replyMode: { kind: 'bot', botId: 'a' }, createdAt: 1 })
  const turn = { operationId: 'op1', botId: 'a', botName: 'A', avatar: null, agent: 'claude', sessionId: 'bot-group-member-1' }
  const message = store.append({ id: 'm1', groupId: 'g1', author: { kind: 'owner' }, text: 'hi @A', createdAt: 2, turns: [turn] },
    new Map([['op1', '[]']]))
  assert.equal(message.sequence, 1)
  assert.equal(store.pending().length, 1)
  assert.equal(store.memberOf('bot-group-member-2')?.member.botId, 'b')
  store.delivered(['op1'])
  store.update({ ...store.message('m1'), turns: [{ ...turn, reply: 'ok' }] })
  assert.equal(store.pending().length, 0)
  assert.equal(store.operationMessage('op1').turns[0].reply, 'ok')
  assert.equal(store.listing().length, 1)
})

test('request shapes are checked by the same schemas the page sends', () => {
  assert.equal(lib.group.BotGroupSend.safeParse({}).success, false)
  assert.equal(lib.group.BotGroupDelete.safeParse({ groupId: 'g1' }).success, true)
})
