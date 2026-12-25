// The CLI can set itself a time to go on with its work. That ends with the CLI, so it is waited for.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './seat-fixtures/driver.mjs'
import { leftBy } from '../core/seat/background.mjs'
import { seatStatus } from '../core/agent/status.mjs'

const DUE = 80_000
// As the real CLI reported it on 2026-12-25.
const plan = (x, response = { scheduledFor:DUE, clampedDelaySeconds:60, wasClamped:false, endsTurnWhenAlone:false, outsideLoop:true }, more = {}) =>
  x.put('PostToolUse', { prompt_id:'p', tool_name:'ScheduleWakeup', tool_use_id:'w', tool_input:{ delaySeconds:60, reason:'look at the build', prompt:'go on' }, tool_response:response, ...more })
async function planned(t) {
  const x = fixture(t)
  x.put('SessionStart'); x.put('UserPromptSubmit', { prompt:'go', prompt_id:'p' }); plan(x)
  x.put('Stop', { prompt_id:'p', background_tasks:[] }); await x.tick()
  return x
}
const left = x => leftBy(x.seat()).map(b => b.description)

test('a wake-up outlasts the Stop and a restart of the host, and the row says something is still to come', async t => {
  const x = await planned(t); x.restart()
  assert.equal(x.seat().state, 'idle'); assert.deepEqual(left(x), ['look at the build'])
  const row = seatStatus(x.seat())
  assert.deepEqual([row.state, row.workingMode, row.backgroundCommands], ['working', 'monitoring', ['look at the build']])
})
test('it is over once it has come; what the person says before that leaves it standing', async t => {
  const x = await planned(t)
  x.put('UserPromptSubmit', { prompt:'hello', prompt_id:'q' }, 'a', DUE - 30_000); x.put('Stop', { prompt_id:'q' }, 'a', DUE - 20_000); await x.tick()
  assert.equal(left(x).length, 1)
  x.put('UserPromptSubmit', { prompt:'go on', prompt_id:'r' }, 'a', DUE + 200); await x.tick()
  assert.deepEqual(left(x), [])
})
test('it is over when it is called off, by the CLI or with the turn, and with the CLI', async t => {
  for (const end of [x => plan(x, { scheduledFor:0, clampedDelaySeconds:0, wasClamped:false, stopped:true, cancelledWakeups:1 }),
    x => x.put('SessionEnd', { reason:'other' }), x => x.put('SessionStart', { session_id:'n', source:'clear' }),
    x => { x.put('UserPromptSubmit', { prompt:'more', prompt_id:'q' }, 'a', 900); x.put('Interrupt', { prompt_id:'q' }, 'a', 901) }]) {
    const x = await planned(t); assert.equal(left(x).length, 1)
    end(x); await x.tick(); assert.deepEqual(left(x), [])
  }
})
test('one that never came does not hold the seat for ever; one of a helper or without a time is none', async t => {
  const x = await planned(t)
  x.elapse(DUE + 9 * 60_000); await x.tick(); assert.equal(left(x).length, 1)
  x.elapse(2 * 60_000); await x.tick(); assert.deepEqual(left(x), [])
  plan(x, { scheduledFor:'soon' }); plan(x, undefined, { agent_id:'h' }); plan(x, 'Scheduled'); await x.tick()
  assert.deepEqual(left(x), [])
})
