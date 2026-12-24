// A conversation whose CLI is gone: it can still be read, and speaking to it starts the CLI again once.
import test from 'node:test'
import assert from 'node:assert/strict'
import { harness, sendRequest } from './session-fixtures/harness.mjs'
import { mutation } from '../core/session/lib/session-lib.generated.mjs'

const id = 'session-a'
// Session a is a chat of the kind the host may start again; `reopen` gives it the seat 'c'.
function chat(t) {
  const h = harness(t), w = { ...h, opened: 0, fail: null, wait: null,
    fence: () => h.j.history({ sessionId: id, direction: 'tail' }).page.fence,
    items: () => h.j.history({ sessionId: id, direction: 'tail' }).page.items.map(i => i.body),
    receipt: op => h.j.history({ sessionId: id, direction: 'tail' }).page.submissions.find(s => s.clientMessageId === op) }
  const live = () => { const s = h.x.d.seats().find(s => s.id === h.options.seatOf(id)); return !!s && !w.closed.has(s.id) && s.fault !== 'terminal_gone' }
  w.closed = new Set()
  let opening = null
  const reopen = () => opening ??= (async () => {
    w.opened++
    await w.wait
    if (w.fail) throw w.fail
    const seat = 'c' + w.opened
    h.x.add(seat); h.names.delete([...h.names].find(p => p[1] === id)[0]); h.names.set(seat, id); h.j.sync()
  })().finally(() => { opening = null })
  h.j.close()
  h.options.chatOf = sid => sid === id ? { live, reopen } : null
  h.open()
  return Object.defineProperty(w, 'j', { get: () => h.j })
}
const end = async (w, seat = 'a') => { w.x.states.get(seat).alive = false; await w.x.tick() }

test('the CLI ended: the chat stays readable, one message starts it again and is queued exactly once', async t => {
  const w = chat(t), frames = []
  const stop = w.j.subscribe({ sessionId: id }, f => frames.push(f))
  t.after(stop)
  await w.hook('SessionStart')
  await w.hook('UserPromptSubmit', { prompt: 'before', prompt_id: 'p1' })
  await end(w)
  assert.equal(w.items().find(b => b.kind === 'turn').state, 'unverifiable')
  assert.equal(frames.some(f => f.type === 'end'), false)

  let go; w.wait = new Promise(done => { go = done })
  const seen = w.fence(), one = sendRequest(id, 'op-1', seen, 'again'), two = sendRequest(id, 'op-2', seen, 'and more')
  // The same message twice while the CLI starts, and another one written against the same screen.
  const answers = Promise.all([w.j.send(one), w.j.send(one), w.j.send(two)])
  go()
  const [a, b, c] = await answers
  assert.deepEqual([a.ok, b.ok, c.ok, w.opened], [true, true, true, 1])
  assert.deepEqual([a.replayed, b.replayed], [false, true])
  assert.deepEqual(w.x.rows('c1').map(r => r.body), ['again', 'and more'])
  assert.deepEqual(w.x.rows('a'), [])
  assert.deepEqual(a.value.queued, { messageId: 'op-1', position: 0, state: 'waiting' }, 'the CLI is still starting')
  assert.equal(a.fence, w.fence(), 'the receipt names the seat it went to')
  assert.notEqual(w.fence(), seen)
  assert.equal(frames.at(-1).fence, w.fence(), 'the open page hears of it on the same subscription')
  // Asked again later, also after a host restart: the first answer, and nothing new.
  w.j.close(); w.open()
  assert.equal((await w.j.send(one)).replayed, true)
  assert.equal(w.x.rows('c1').length, 2)
})

test('a tab just closed, whose seat has not been seen to end, takes no message', async t => {
  const w = chat(t); w.closed.add('a')
  assert.equal((await w.j.send(sendRequest(id, 'op', w.fence(), 'hello'))).ok, true)
  assert.deepEqual([w.opened, w.x.rows('a').length, w.x.rows('c1').length], [1, 0, 1])
})

test('the CLI does not start: a refusal that leaves nothing behind, so the same words can be sent again', async t => {
  const w = chat(t); await end(w)
  w.fail = Error('not installed')
  const req = sendRequest(id, 'op', w.fence(), 'hello')
  const no = await w.j.send(req)
  assert.deepEqual([no.ok, no.refusal.code], [false, 'agent_session_owner_restart_failed'])
  w.fail = null
  assert.equal((await w.j.send(req)).ok, true)
  assert.equal(w.x.rows('c2').length, 1)
})

test('a conversation that begins anew is marked, once, and one that is gone on with is not', async t => {
  const w = chat(t), marks = () => w.items().filter(b => b.kind === 'status').length
  await w.hook('SessionStart', { session_id: 's1', source: 'startup' }); assert.equal(marks(), 0)
  await w.hook('UserPromptSubmit', { session_id: 's1', prompt: 'x', prompt_id: 'p1' })
  await w.hook('SessionStart', { session_id: 's2', source: 'resume' }); assert.equal(marks(), 0)
  await w.hook('SessionStart', { session_id: 's3', source: 'clear' }); assert.equal(marks(), 1)
  await w.hook('SessionStart', { session_id: 's4', source: 'startup' }); assert.equal(marks(), 1)
})

test('only a message that could be sent starts the CLI', async t => {
  const w = chat(t); await end(w)
  const f = w.fence()
  assert.equal(w.j.send(sendRequest(id, 'a', f + 1, 'x')).refusal.code, 'agent_session_checkpoint_stale')
  assert.equal(w.j.send(sendRequest(id, 'b', f, '  ')).refusal.code, 'agent_session_operation_invalid')
  assert.equal(w.opened, 0)
})

test('what the old seat still settles after the change reaches its receipt', async t => {
  const w = chat(t); await w.hook('SessionStart')
  assert.equal(w.j.send(sendRequest(id, 'typed', w.fence(), 'one')).ok, true); await w.x.tick()
  w.closed.add('a')
  await w.j.send(sendRequest(id, 'next', w.fence(), 'two'))
  assert.equal(w.receipt('typed').dispatchState, 'pending')
  w.x.states.get('a').alive = false; await w.x.tick()
  assert.equal(w.receipt('typed').dispatchState, 'unknown'); assert.equal(w.x.rows('c1').length, 1, 'nothing typed is said twice')
})

test('what still waited goes along to the new seat, paused, with what is said after it', async t => {
  const w = chat(t); w.x.states.get('a').idle = false
  assert.equal(w.j.send(sendRequest(id, 'waiting', w.fence(), 'one')).value.queued.state, 'waiting')
  w.closed.add('a')
  assert.equal((await w.j.send(sendRequest(id, 'next', w.fence(), 'two'))).value.queued.position, 1)
  const { queuedMessages, queuePause } = w.j.history({ sessionId: id, direction: 'tail' }).page
  assert.deepEqual([queuedMessages.map(m => m.messageId), queuePause], [['waiting', 'next'], { reason: 'restarted' }])
  assert.deepEqual([w.x.rows('a'), w.receipt('waiting')], [[], undefined])
})

test('what waits for a seat that nothing can start again can still be changed and deleted', async t => {
  const w = chat(t); w.x.add('b'); w.x.states.get('b').idle = false; w.j.sync()
  const page = () => w.j.history({ sessionId: 'session-b', direction: 'tail' }).page
  assert.equal(w.j.send(sendRequest('session-b', 'waits', page().fence, 'one')).value.queued.state, 'waiting')
  await end(w, 'b'); assert.deepEqual([page().queuedMessages.length, page().queuePause], [1, { reason: 'ended' }])
  let n = 0
  const press = (name, fields) => w.j[name]({ envelope: { sessionId: 'session-b', clientOperationId: 'd' + ++n, expectedRuntimeFence: page().fence,
    payloadFingerprint: mutation.structuredAgentSessionPayloadFingerprint({ method: 'agentSession.' + name, sessionId: 'session-b', fields }) }, ...fields })
  assert.equal((await press('queuedMessagesResume', {})).ok, false)
  assert.deepEqual(press('queuedMessageDelete', { messageId: 'waits' }).value, { deleted: true, messageId: 'waits' }); assert.deepEqual(page().queuedMessages, [])
})

test('a room member, which only its room starts, is refused as before and its reading ends', async t => {
  const w = chat(t); w.x.add('b')
  w.j.sync()
  const f = w.j.history({ sessionId: 'session-b', direction: 'tail' }).page.fence, frames = []
  w.j.subscribe({ sessionId: 'session-b' }, e => frames.push(e.type))
  await end(w, 'b')
  assert.equal(w.j.send(sendRequest('session-b', 'op', f, 'x')).refusal.code, 'agent_session_ownership_unknown')
  w.names.delete('b'); w.j.sync()
  assert.equal(frames.at(-1), 'end')
  assert.throws(() => w.j.history({ sessionId: 'session-b', direction: 'tail' }), { code: 'agent_session_ownership_unknown' })
  assert.equal(w.opened, 0)
})
