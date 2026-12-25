// A Stop hook of the person's own can refuse the Stop and send the CLI on with the same turn.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './seat-fixtures/driver.mjs'

const tool = (x, fields = {}, at) => x.put('PreToolUse', { prompt_id:'p', tool_name:'Bash', tool_use_id:'u', tool_input:{ command:'x' }, ...fields }, 'a', at)
async function stopped(t, end = 'Stop') {
  const x = fixture(t)
  x.put('SessionStart'); x.put('UserPromptSubmit', { prompt:'go', prompt_id:'p' }); x.put(end, { prompt_id:'p', last_assistant_message:'one' }, 'a', 210)
  await x.tick()
  return x
}

test('the next tool of the same turn puts the seat back to work, and its next Stop ends it', async t => {
  const x = await stopped(t); assert.equal(x.seat().state, 'idle')
  tool(x, {}, 220); await x.tick()
  assert.deepEqual([x.seat().state, x.seat().promptId], ['busy', 'p'])
  x.put('Stop', { prompt_id:'p', last_assistant_message:'two', stop_hook_active:true }, 'a', 230); await x.tick()
  assert.deepEqual([x.seat().state, x.seat().lastMessage], ['idle', 'two'])
})

test('a tool that came before the Stop, one of a helper and one of another turn change nothing', async t => {
  const x = await stopped(t)
  tool(x, {}, 205); tool(x, { agent_id:'h' }, 220); tool(x, { prompt_id:'q' }, 220); await x.tick()
  assert.equal(x.seat().state, 'idle')
})

test('after the person stopped the turn, a late tool does not begin it again', async t => {
  const x = await stopped(t, 'Interrupt')
  tool(x, {}, 220); await x.tick()
  assert.equal(x.seat().state, 'idle')
})
