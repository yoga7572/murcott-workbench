// A turn that failed, as the side lists get it: on the tab of its seat, from the hook to the snapshot that
// goes to the page. The page's half is desktop/src/renderer/src/components/bots/seat-stops.terminal.spec.tsx.
import test from 'node:test'
import assert from 'node:assert/strict'
import { stopAfter, stopOf } from '../core/agent/stops.mjs'
import { world } from './agent-fixtures/world.mjs'
import { failures } from './session-fixtures/failures.mjs'

const w = { worktree: 'id:r::/w' }, ask = { ...w, agent: 'claude', launchAgent: 'claude', viewMode: 'terminal' }

async function seated(t, more = {}) {
  const x = await world(t, { agents: more }), { tab } = await x.tabs.createTerminal(ask), id = tab.parentTabId
  const seen = []
  x.tabs.subscribe(w, e => seen.push(e.tabs[0]?.agentStatus))
  const hook = async (name, fields) => { x.hook(id, name, fields); await x.round() }
  await hook('SessionStart', { source: 'startup' })
  let n = 0
  return { x, id, hook, now: () => x.tabs.list(w).tabs[0].agentStatus, sent: () => seen.at(-1),
    async turn(failure) {
      const prompt_id = 'p' + ++n
      await hook('UserPromptSubmit', { prompt_id, prompt: 'go' })
      await hook(failure ? 'StopFailure' : 'Stop', { prompt_id, ...(failure ? failure.hook : { last_assistant_message: 'done' }) })
    } }
}
const failure = s => s?.mainAgent?.failure

test('error, timeout and usage limit reach the tab apart from each other, and none of them asks for the person', async t => {
  const a = await seated(t)
  await a.turn(); assert.deepEqual([a.now().state, a.now().mainAgent], ['done', undefined])
  for (const [name, said] of [['dropped', { error: 'error', held: true }], ['idle', { error: 'timeout', held: true }],
    ['usage', { error: 'rate_limit', held: true, usageLimit: {} }]]) {
    await a.turn(failures[name])
    assert.deepEqual([a.now().state, a.now().mainAgent.outcome, failure(a.now())], ['done', 'failure', said], name)
    assert.deepEqual(failure(a.sent()), said, name + ': also in what was sent')
    assert.equal(a.now().lastAssistantMessage, undefined, 'the words of the failure are no answer')
  }
})
test('it goes when messages are taken again, when the person speaks in the terminal, and with the next turn', async t => {
  const a = await seated(t), seats = a.x.agents.seats
  await a.turn(failures.dropped); await seats.resume(a.id); await a.x.round()
  assert.deepEqual([a.now().state, a.now().mainAgent, a.now().sessionBoundary], ['done', undefined, true], 'nor is it a finished turn now')
  assert.equal(a.sent().mainAgent, undefined)
  await a.turn(failures.usage); assert.ok(failure(a.now()))
  await a.hook('UserPromptSubmit', { prompt_id: 'typed', prompt: 'more' })
  assert.deepEqual([a.now().state, a.now().mainAgent], ['working', undefined])
  await a.hook('Stop', { prompt_id: 'typed', last_assistant_message: 'done' })
  assert.deepEqual([a.now().state, a.now().mainAgent, a.now().sessionBoundary], ['done', undefined, undefined])
})
test('it is still there after the host was started again', async t => {
  const a = await seated(t)
  await a.turn(failures.usage); a.x.close(); await a.x.open()
  assert.deepEqual(failure(a.now()), { error: 'rate_limit', held: true, usageLimit: {} })
})
test('when the limit resets is taken from whoever knows; once that has passed the host takes the mark back itself', async t => {
  let now = Date.now(), more = null
  const a = await seated(t, { clock: () => now }), resetsAt = now + 3_600_000
  a.x.agents.failures(() => more)
  await a.turn(failures.usage); assert.deepEqual(failure(a.sent()).usageLimit, {})
  more = { kind: 'usage', resetsAt }; a.x.agents.look(a.id)
  assert.deepEqual(failure(a.sent()).usageLimit, { resetsAt })
  now = resetsAt - 1; await a.x.round(); assert.ok(failure(a.sent()))
  now = resetsAt; await a.x.round()
  assert.deepEqual([a.sent().mainAgent, a.sent().sessionBoundary, a.now().mainAgent], [undefined, true, undefined])
})
test('stopAfter: a failure of another turn than the one under way is none; one that has gone on is not held', () => {
  const e = (disposition, promptId, payload = {}) => ({ disposition, promptId, payload })
  const run = (...all) => all.reduce(stopAfter, {})
  assert.equal(run(e('owner_turn', 'a'), e('owner_turn', 'b'), e('stop_failure', 'a')).failed, null)
  assert.equal(run(e('owner_turn', 'a'), e('stop_failure', 'a', { error: 'server_error' })).failed.kind, 'error')
  assert.equal(run(e('owner_turn', 'a'), e('stop_failure', 'a'), e('outbox_submit', 'b')).failed, null)
  const failed = { kind: 'error' }, seat = more => ({ state: 'stuck', hookState: 'idle', fault: null, ...more })
  assert.deepEqual([seat({ fault: 'stop_failure' }), seat({ fault: 'terminal_gone' }), seat()].map(s => stopOf(s, failed, 0).held), [true, true, false])
  assert.equal(stopOf(seat(), null, 0), null)
})
test('a CLI that was left failed no more in a tab; where a chat still offers to go on, the failure stands', async t => {
  const a = await seated(t); let more = null
  a.x.agents.failures(() => more)
  await a.turn(failures.dropped); more = { kind: 'error' }
  await a.hook('SessionEnd', { reason: 'other' })
  assert.deepEqual(failure(a.sent()), { error: 'error', held: true })
  more = null; a.x.agents.look(a.id)
  assert.deepEqual([a.sent().mainAgent, a.sent().sessionBoundary], [undefined, true])
})
test('a turn the person stopped is no finished turn, and the answer of an earlier one does not stand for it', async t => {
  const a = await seated(t)
  await a.turn()
  assert.deepEqual([a.now().sessionBoundary, a.now().lastAssistantMessage], [undefined, 'done'])
  await a.hook('UserPromptSubmit', { prompt_id: 'long', prompt: 'write a lot' })
  await a.hook('Interrupt', { prompt_id: 'long', source: 'user', reason: 'stop' })
  assert.deepEqual([a.now().state, a.now().sessionBoundary, a.now().lastAssistantMessage, a.now().mainAgent], ['done', true, undefined, undefined])
  a.x.close(); await a.x.open()
  assert.deepEqual([a.now().state, a.now().sessionBoundary, a.now().lastAssistantMessage], ['done', true, undefined], 'nor after the host was started again')
  await a.turn()
  assert.deepEqual([a.now().sessionBoundary, a.now().lastAssistantMessage], [undefined, 'done'], 'the next one that is finished is')
})
test('a seat that has taken over a conversation whose last turn failed says so, until the chat has no button or a turn begins', async t => {
  const a = await seated(t); let more = { kind: 'timeout' }
  a.x.agents.failures(() => more); a.x.agents.look(a.id)
  assert.deepEqual([a.now().state, failure(a.now())], ['done', { error: 'timeout', held: true }])
  more = null; a.x.agents.look(a.id)
  assert.deepEqual([a.now().mainAgent, a.now().sessionBoundary], [undefined, true])
  more = { kind: 'timeout' }; a.x.agents.look(a.id)
  await a.hook('UserPromptSubmit', { prompt_id: 'typed', prompt: 'more' })
  assert.deepEqual([a.now().state, a.now().mainAgent], ['working', undefined], 'what the chat has not heard of yet does not bring it back')
  await a.hook('Stop', { prompt_id: 'typed', last_assistant_message: 'done' })
  assert.deepEqual([a.now().mainAgent, a.now().sessionBoundary], [undefined, undefined])
})
