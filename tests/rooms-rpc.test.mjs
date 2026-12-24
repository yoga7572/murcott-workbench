import test from 'node:test'
import assert from 'node:assert/strict'
import { createRpcHost } from '../core/rpc/host.mjs'
import { registerRoomRpc } from '../core/rooms/rpc.mjs'
import { fixture, lib } from './rooms-fixtures/service.mjs'
import { fakeSeats } from './rooms-fixtures/seats.mjs'

function client(t, service) {
  const host = createRpcHost({ runtimeId: 'owner-ui' })
  registerRoomRpc(host, service)
  const sent = []
  const wire = host.connection({ sendText: text => sent.push(JSON.parse(text)) })
  let seq = 0
  t.after(() => wire.onClose())
  return async (method, params) => {
    const id = String(++seq)
    await wire.onText(JSON.stringify({ id, method: 'bots.groups.' + method, params }))
    const reply = sent.shift()
    assert.equal(reply.id, id)
    assert.equal(reply._meta.runtimeId, 'owner-ui')
    if (reply.ok) assert.equal(reply._meta.source, 'real')
    return reply
  }
}
test('all eleven methods on the real host use the desktop envelopes from create through delete', async t => {
  const seats = fakeSeats(), { service } = fixture(t, { seats })
  const call = client(t, service)
  const ok = async (name, params, keys) => {
    const { ok, result, error } = await call(name, params)
    assert.equal(ok, true, JSON.stringify(error))
    assert.deepEqual(Object.keys(result).sort(), keys.sort(), name)
    return result
  }
  const g = lib.recordSchema.BotGroupSchema.parse((await ok('create', { name: 'RPC', botIds: ['1'] }, ['group'])).group)
  const id = { groupId: g.id }
  assert.deepEqual((await ok('list', undefined, ['groups'])).groups, [g])
  const changed = lib.schema.BotGroupSchema.parse((await ok('update', { ...id, revision: 1, botIds: ['1', '2'] }, ['group'])).group)
  assert.equal(changed.revision, 2)
  assert.deepEqual(await ok('reorder', { ...id, sidebarOrder: 8 }, ['ok']), { ok: true })
  const thread = await ok('newThread', id, ['group', 'threadId'])
  assert.equal(lib.schema.BotGroupSchema.parse(thread.group).threads[0].id, thread.threadId)
  const where = { ...id, threadId: thread.threadId }
  const { message } = await ok('send', { ...where, revision: 2, text: '@Birch hello',
    messageId: '26000000-0000-4000-8000-000000000001' }, ['message'])
  assert.deepEqual(lib.schema.BotGroupMessageSchema.parse(message), message)
  const op = message.turns[0].operationId
  assert.equal(seats.accepted.get(op).seat, thread.group.threads[0].members[1].sessionId)
  await seats.event(op, { type: 'reply', first: true, text: 'hi' })
  const page = await ok('read', { ...where, includeReplies: true }, ['group', 'messages', 'hasEarlier', 'replyCursor'])
  assert.equal(lib.schema.BotGroupMessageSchema.parse(page.messages[0]).turns[0].reply, 'hi')
  assert.equal(page.group.threads[0].title, '@Birch hello')
  assert.deepEqual(await ok('turnRows', { ...where, operationId: op }, ['items']), { items: [] })
  assert.deepEqual(await ok('stop', { ...where, botId: '2' }, ['results']), { results: [{ ok: true }] })
  const renamed = await ok('renameThread', { ...where, title: 'Renamed\nthread' }, ['group'])
  assert.equal(lib.schema.BotGroupSchema.parse(renamed.group).threads[0].title, 'Renamed thread')
  assert.deepEqual(await ok('delete', id, ['deleted']), { deleted: true })
  assert.deepEqual(await ok('list', {}, ['groups']), { groups: [] })
  assert.equal((await call('read', where)).error.code, 'group_not_found')
})

test('invalid params on all eleven RPCs are rejected by the real host; no writes or fallbacks', async t => {
  const { service, events } = fixture(t)
  const call = client(t, service)
  for (const name of ['list', 'create', 'update', 'reorder', 'read', 'turnRows', 'send', 'stop', 'newThread', 'renameThread', 'delete']) {
    const reply = await call(name, { groupId: 7 })
    assert.equal(reply.ok, false, name)
    assert.equal(reply.error.code, 'invalid_params', name)
  }
  assert.deepEqual(events, [])
  const g = (await call('create', { name: 'Here', botIds: ['1'] })).result.group
  const base = { groupId: g.id, revision: 1, messageId: '26000000-0000-4000-8000-000000000002' }
  assert.equal((await call('send', { ...base, text: ' ' })).error.code, 'invalid_params')
  assert.equal((await call('send', { ...base, text: '@Nobody hello' })).error.code, 'groupMentionUnavailable')
  assert.deepEqual(service.read({ groupId: g.id }).messages, [])
})

test('identity, when supplied by a host, is not taken from user params', async t => {
  const handlers = new Map()
  registerRoomRpc({ method: (k, fn) => handlers.set(k, fn) }, fixture(t).service)
  const create = handlers.get('bots.groups.create')
  const params = { name: 'Owner only', botIds: ['1'], caller: { kind: 'desktop' } }
  for (const caller of [null, { kind: 'bot' }])
    await assert.rejects(create(params, { caller }), { code: 'forbidden' })
  await assert.rejects(create({ ...params, remoteBots: [] }, { caller: { kind: 'paired-device' } }), { code: 'forbidden' })
  assert.equal((await create(params, { caller: { kind: 'paired-device' } })).group.name, 'Owner only')
})
