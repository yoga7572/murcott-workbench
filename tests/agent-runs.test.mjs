// The model and the effort beside the composer: what the CLI said, and nothing made up.
import test from 'node:test'
import assert from 'node:assert/strict'
import { runsAfter, saidRuns } from '../core/agent/runs.mjs'
import { harness } from './session-fixtures/harness.mjs'

const said = (...events) => events.reduce((runs, [name, payload, disposition = 'x']) => runsAfter(runs, { name, payload, disposition }), {})
const level = level => ({ effort: { level } })
const high = { options: { effort: 'high' } }

test('launch preferences never supply unreported model or effort values', () => {
  assert.equal(saidRuns(undefined, high), null)
  assert.equal(saidRuns(said(['UserPromptSubmit', {}]), high), null, 'no model was named, so nothing is said')
  const begun = said(['SessionStart', { model: 'opus-x', source: 'startup' }, 'session_start'])
  assert.deepEqual(saidRuns(begun, high), { model: 'opus-x' })
  assert.deepEqual(saidRuns(begun, undefined), { model: 'opus-x' }, 'nothing is known of the effort')
  assert.deepEqual(saidRuns(runsAfter(begun, { name: 'Stop', payload: { model: 'sonnet-y', ...level('low') } }), high), { model: 'sonnet-y', effort: 'low' })
})
test('an effort the CLI no longer says is gone, and not the one of the start again', () => {
  const low = said(['Stop', { model: 'opus-x', ...level('low') }])
  assert.equal(saidRuns(runsAfter(low, { name: 'SessionStart', disposition: 'session_start', payload: { source: 'startup' } })), null)
  assert.deepEqual(saidRuns(runsAfter(low, { name: 'PreToolUse', payload: { model: 'sonnet-y' } })), { model: 'sonnet-y' })
  assert.deepEqual(saidRuns(runsAfter(low, { name: 'PreToolUse', payload: { model: 'opus-x' } }), high), { model: 'opus-x', effort: 'low' }, 'a tool call never says it')
  assert.deepEqual(saidRuns(runsAfter(low, { name: 'Stop', payload: { model: 'haiku-z' } }), high), { model: 'haiku-z' })
  assert.deepEqual(saidRuns(runsAfter(low, { name: 'Interrupt', payload: { source: 'murcott' } }), high), { model: 'opus-x', effort: 'low' })
})
test('a helper, or another conversation, says nothing of what the seat runs', () => {
  const own = said(['Stop', { model: 'opus-x', ...level('high') }])
  for (const e of [{ name: 'PostToolUse', payload: { model: 'haiku-z', agent_id: 'a' } }, { name: 'SubagentStop', payload: { model: 'haiku-z', agent_id: 'a', ...level('low') } },
    { name: 'Stop', disposition: 'inactive_session', payload: { model: 'haiku-z' } }]) assert.deepEqual(runsAfter(own, e), own)
})
test('a chat\'s options tell it, also after a restart of the host', async t => {
  const h = harness(t), runs = () => h.j.options({ sessionId: 'session-a' }).current.runs
  h.options.describeSession = () => ({ workspaceId: 'w', agent: 'claude', launch: high })
  h.j.close(); h.open()
  await h.hook('SessionStart', { model: 'opus-x', source: 'startup' }); assert.deepEqual(runs(), { model: 'opus-x' })
  await h.hook('UserPromptSubmit', { prompt: 'hi', prompt_id: 'p' })
  await h.hook('Stop', { prompt_id: 'p', model: 'opus-x', ...level('max') }); assert.deepEqual(runs(), { model: 'opus-x', effort: 'max' })
  h.j.close(); h.open(); assert.deepEqual(runs(), { model: 'opus-x', effort: 'max' })
})
