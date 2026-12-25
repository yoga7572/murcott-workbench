// What a CLI leaves running after its turn: how it is known, and when it is no longer there.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './seat-fixtures/driver.mjs'
import { seatStatus } from '../core/agent/status.mjs'

const shell = (id, more = {}) => ({ id, type: 'shell', status: 'running', description: 'Run ' + id, command: 'TOKEN=x run', ...more })
const ids = x => x.seat().background.map(b => b.id)

test('the list of a Stop is taken whole, without the command, and outlives the host', async t => {
  const x = fixture(t)
  x.put('SessionStart'); x.put('UserPromptSubmit', { prompt: 'go' })
  x.put('Stop', { background_tasks: [shell('a'), shell('b', { status: 'completed' }), { id: 7 }, null] }); await x.tick()
  assert.deepEqual(x.seat().background, [{ id: 'a', type: 'shell', description: 'Run a' }])
  x.restart(); assert.deepEqual(ids(x), ['a'])
  x.put('UserPromptSubmit', { prompt: 'more', prompt_id: 'q' }); await x.tick(); assert.deepEqual(ids(x), ['a'], 'a new turn ends nothing')
  x.put('Stop', { prompt_id: 'q', background_tasks: [] }); await x.tick(); assert.deepEqual(ids(x), [])
})

test('one started in a turn that is cut short is known all the same', async t => {
  const x = fixture(t)
  x.put('SessionStart'); x.put('UserPromptSubmit', { prompt: 'go' })
  const ran = { tool_name: 'Bash', tool_use_id: 'u', tool_input: { command: 'sleep 9', description: 'Wait' }, tool_response: { stdout: '', backgroundTaskId: 'a' } }
  x.put('PostToolUse', ran); x.put('Interrupt'); await x.tick()
  assert.deepEqual(x.seat().background, [{ id: 'a', type: 'shell', description: 'Wait' }])
})

test('/clear leaves it running; the end of the CLI does not', async t => {
  const x = fixture(t)
  x.put('SessionStart'); x.put('UserPromptSubmit', { prompt: 'go' }); x.put('Stop', { background_tasks: [shell('a')] })
  x.put('SessionEnd', { reason: 'clear' }); x.put('SessionStart', { session_id: 'next', source: 'clear' }); await x.tick()
  assert.deepEqual(ids(x), ['a'])
  x.put('SessionEnd', { session_id: 'next', reason: 'other' }); await x.tick(); assert.deepEqual(ids(x), [])
})

test('the page is told that the agent is done and what it still watches', () => {
  const seat = { id: 's', state: 'idle', updatedAt: 5, stateSince: 4, prompt: 'go', lastMessage: 'started', background: [{ id: 'a', type: 'shell', description: 'Run a' }, { id: 'b', type: 'monitor', description: null }] }
  const s = seatStatus(seat)
  assert.deepEqual([s.state, s.workingMode, s.backgroundCommands, s.mainAgent], ['working', 'monitoring', ['Run a', 'monitor'], { state: 'done', outcome: 'success', stateStartedAt: 4 }])
  assert.equal(seatStatus(seat, null, null, true).mainAgent.outcome, 'cancellation')
  assert.deepEqual([seatStatus({ ...seat, state: 'busy' }).workingMode, seatStatus({ ...seat, background: [] }).state], [undefined, 'done'])
})
