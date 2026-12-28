import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { world } from './agent-fixtures/world.mjs'

const w = { worktree: 'id:r::/w' }
const launch = { ...w, agent: 'claude', launchAgent: 'claude', viewMode: 'terminal', activate: false, select: true, navigation: 'caller' }

async function ready(t, busy = true) {
  const x = await world(t)
  const { tab } = await x.tabs.createTerminal(launch), id = tab.parentTabId
  const turn = (name, fields = {}) => x.hook(id, name, { prompt_id: 'p', ...fields })
  const submit = () => { x.idle = false; turn('UserPromptSubmit', { prompt: 'go' }) }
  const tool = (name, toolId = 'a', toolName = 'Bash', input = { command: 'npm test' }, extra = {}) =>
    turn(name, { tool_use_id: toolId, tool_name: toolName, tool_input: input, ...extra })
  const row = () => x.tabs.list(w).tabs[0].agentStatus
  const fields = () => [row()?.toolName, row()?.toolInput]
  x.hook(id, 'SessionStart'); await x.round()
  if (busy) { submit(); await x.round() }
  return { x, id, turn, submit, tool, row, fields }
}

const none = [undefined, undefined]
for (const end of ['PostToolUse', 'PostToolUseFailure', 'Stop', 'Interrupt', 'StopFailure', 'SessionEnd']) {
  test('current tool clears on ' + end, async t => {
    const { x, tool, turn, fields } = await ready(t)
    tool('PreToolUse'); await x.round()
    assert.deepEqual(fields(), ['Bash', 'npm test'])
    if (end.startsWith('PostToolUse')) tool(end)
    else { x.idle = true; turn(end, { error: 'error' }) }
    await x.round()
    assert.deepEqual(fields(), none)
  })
}
test('the latest main tool wins; helpers and unrelated ends do not change it', async t => {
  const { x, tool, fields } = await ready(t)
  tool('PreToolUse'); await x.round()
  tool('PreToolUse', 'b', 'Edit', { file_path: '/work/file.js', new_string: 'text' }); await x.round()
  assert.deepEqual(fields(), ['Edit', 'file.js'])
  tool('PreToolUse', 'c', 'Read', { file_path: '/other' }, { agent_id: 'child' })
  tool('PostToolUse', 'b', 'Edit', {}, { agent_id: 'child' })
  tool('PostToolUse', 'a'); await x.round()
  assert.deepEqual(fields(), ['Edit', 'file.js'])
  tool('PostToolUse', 'b'); await x.round()
  assert.deepEqual(fields(), none)
  tool('PreToolUse'); tool('PreToolUse', 'b', 'Read', { file_path: '/file' }); tool('PostToolUse', 'b'); await x.round()
  assert.deepEqual(fields(), none, 'never fall back to an older tool')
  tool('PreToolUse'); tool('PostToolUse', undefined, 'Bash', {}, { tool_use_id: undefined }); await x.round()
  assert.deepEqual(fields(), none)
  tool('PreToolUse', undefined, 'Bash', { command: 'test' }, { tool_use_id: undefined }); await x.round()
  assert.deepEqual(fields(), ['Bash', 'test'])
  tool('PostToolUse', 'z'); await x.round(); assert.deepEqual(fields(), none)
  tool('PreToolUse'); tool('PreToolUse', 'b', ''); await x.round(); assert.deepEqual(fields(), none)
})
test('host restart reconstructs the current tool, not a copy in the tab book', async t => {
  const { x, tool, fields } = await ready(t)
  tool('PreToolUse'); await x.round()
  assert.deepEqual(fields(), ['Bash', 'npm test'])
  x.close(); await x.open()
  assert.deepEqual(fields(), ['Bash', 'npm test'])
  tool('PostToolUse'); await x.round()
  assert.deepEqual(fields(), none)
})
test('fifty events in one round or two rounds yield only the final change per round', async t => {
  const { x, tool, fields } = await ready(t), seen = []
  x.tabs.subscribe(w, e => seen.push(e.tabs[0].agentStatus)); seen.length = 0
  for (let i = 0; i < 50; i++) tool('PreToolUse', String(i), 'Bash', { command: 'command ' + i })
  await x.round()
  assert.equal(seen.length, 1)
  assert.equal(seen[0].toolInput, 'command 49')
  assert.deepEqual(x.timer.lengths(), [500])
  for (let k = 0; k < 2; k++) {
    for (let i = 0; i < 25; i++) tool('PreToolUse', k + '-' + i, 'Bash', { command: k + '-' + i })
    await x.round()
  }
  assert.equal(seen.length, 3); assert.deepEqual(fields(), ['Bash', '1-24'])
  assert.deepEqual(x.timer.lengths(), [500])
  seen.length = 0
  tool('PreToolUse', 'transient'); tool('PostToolUse', 'transient'); await x.round()
  assert.equal(seen.length, 1, 'previous current tool disappears')
  seen.length = 0
  tool('PreToolUse', 'transient'); tool('PostToolUse', 'transient'); await x.round()
  assert.equal(seen.length, 0, 'a transient tool from a blank row is never sent')
})
test('idle to busy and model changes send immediately within the round', async t => {
  const { x, tool, submit, fields } = await ready(t, false), seen = []
  x.tabs.subscribe(w, e => seen.push(e.tabs[0].agentStatus)); seen.length = 0
  submit(); tool('PreToolUse'); await x.round()
  assert.deepEqual(seen.map(s => [s.state, s.toolName]), [['working', undefined], ['working', 'Bash']])
  seen.length = 0
  tool('PreToolUse', 'b', 'Bash', { command: 'another' }, { model: 'reported-model' })
  tool('PreToolUse', 'c', 'Bash', { command: 'final' }); await x.round()
  assert.deepEqual(seen.map(s => [s.model, s.toolInput]), [['reported-model', 'another'], ['reported-model', 'final']])
  assert.deepEqual(fields(), ['Bash', 'final'])
})
for (const kind of ['allow', 'deny', 'dismiss']) {
  test('the permission card stays unchanged; afterward ' + kind, async t => {
    const { x, id, tool, row, fields } = await ready(t)
    const ask = randomUUID(), tool_input = { command: 'npm test' }
    tool('PreToolUse'); await x.round()
    x.status = 'blocked'
    writeFileSync(join(x.root, 'agent/spool', '900000.json'), JSON.stringify({ seat: id, at: Date.now(), ask,
      event: { session_id: 's-1', hook_event_name: 'PermissionRequest', prompt_id: 'p', tool_name: 'Bash', tool_input } }))
    await x.round()
    assert.equal(row().state, 'waiting'); assert.deepEqual(fields(), ['Bash', 'npm test'])
    assert.equal(row().interactivePrompt, JSON.stringify({ approval: { tool: 'Bash', summary: 'npm test' } }))
    assert.deepEqual(x.agents.seats.answer(ask, { kind }), { ok: true })
    x.status = null; await x.round()
    assert.equal(row().state, 'working')
    assert.deepEqual(fields(), kind === 'allow' ? ['Bash', 'npm test'] : none)
    assert.equal(row().interactivePrompt, undefined)
    x.close(); await x.open()
    assert.deepEqual(fields(), kind === 'allow' ? ['Bash', 'npm test'] : none)
    tool('PostToolUse'); await x.round(); assert.deepEqual(fields(), none)
  })
}
test('summary is bounded UTF-16, single line, and never persisted on seat or pane', async t => {
  const { x, tool, fields } = await ready(t)
  const name = 'n'.repeat(59) + '😀suffix', input = 'q'.repeat(159) + '😀suffix'
  tool('PreToolUse', 'a', name, { command: input }); await x.round()
  assert.deepEqual(fields(), ['n'.repeat(59), 'q'.repeat(159)])
  tool('PreToolUse', 'b', 'Bash', { command: '  npm\n  test\t ' }); await x.round()
  assert.deepEqual(fields(), ['Bash', 'npm test'])
  tool('PreToolUse', 'c', 'N'.repeat(90), { command: 'q'.repeat(3000) }); await x.round()
  assert.deepEqual(fields(), ['N'.repeat(60), 'q'.repeat(160)])
  tool('PreToolUse', 'd', 'Read', {}); await x.round()
  assert.deepEqual(fields(), ['Read', undefined])
  tool('PreToolUse', 'e', 'Bash', { command: 'a distinctive input not a saved pane' }); await x.round()
  const pane = new DatabaseSync(join(x.root, 'pane.sqlite'), { readOnly: true })
  const seat = new DatabaseSync(join(x.root, 'seat.sqlite'), { readOnly: true })
  try {
    assert.doesNotMatch(JSON.stringify(pane.prepare('SELECT * FROM pane_books').all()), /a distinctive input|toolInput|toolName/)
    assert.deepEqual(seat.prepare('PRAGMA table_info(seats)').all().map(c => c.name),
      ['id','handle','hooks','state','hookState','sessionId','promptId','fault','updatedAt','permission','transcriptPath',
        'cwd','model','stateSince','permissionMode','prompt','lastMessage','subagents','pause','background','wakeup'])
    assert.doesNotMatch(JSON.stringify(seat.prepare('SELECT * FROM seats').all()), /a distinctive input/)
  } finally { pane.close(); seat.close() }
})
test('no stale tool after a new prompt or when the terminal has gone', async t => {
  const { x, tool, turn, fields } = await ready(t)
  tool('PreToolUse'); await x.round(); assert.deepEqual(fields(), ['Bash', 'npm test'])
  turn('UserPromptSubmit', { prompt_id: 'p2', prompt: 'new turn' }); await x.round()
  assert.deepEqual(fields(), none)
  tool('PreToolUse', 'b', 'Bash', { command: 'work' }, { prompt_id: 'p2' }); await x.round()
  assert.deepEqual(fields(), ['Bash', 'work'])
  x.live.clear(); await x.round(); assert.deepEqual(fields(), none)
})
test('monitoring and restarting a non-busy CLI never expose an old tool', async t => {
  const { x, id, tool, turn, row, fields } = await ready(t)
  tool('PreToolUse'); await x.round()
  assert.deepEqual(fields(), ['Bash', 'npm test'])
  x.idle = true
  turn('Stop', { background_tasks: [{ id: 'a', type: 'shell', status: 'running', description: 'Run a' }] })
  await x.round()
  assert.equal(row().state, 'working')
  assert.equal(row().workingMode, 'monitoring')
  assert.deepEqual(fields(), none)
  // An idle seat may get a tool report with no current prompt. It is not proof of a busy seat.
  tool('PreToolUse', 'stray', 'Read', { file_path: '/file' }, { prompt_id: undefined }); await x.round()
  assert.deepEqual(fields(), none)
  x.agents.startsAgain(() => true); x.agents.look(id)
  assert.equal(row().state, 'working'); assert.equal(row().workingMode, undefined)
  assert.deepEqual(fields(), none)
})
test('a different main tool or a child permission cannot erase the latest main tool', async t => {
  const { x, id, tool, fields } = await ready(t)
  tool('PreToolUse', 'a', 'Read', { file_path: '/one' })
  tool('PreToolUse', 'b', 'Bash', { command: 'main' }); await x.round()
  assert.deepEqual(fields(), ['Bash', 'main'])
  for (const [index, extra] of [{ tool_name: 'Read', tool_input: { file_path: '/one' } },
    { tool_name: 'Bash', tool_input: { command: 'main' }, agent_id: 'child' }].entries()) {
    const ask = randomUUID()
    x.status = 'blocked'
    writeFileSync(join(x.root, 'agent/spool', '90000' + index + '.json'), JSON.stringify({ seat: id, at: Date.now(), ask,
      event: { session_id: 's-1', hook_event_name: 'PermissionRequest', prompt_id: 'p', ...extra } }))
    await x.round()
    assert.deepEqual(x.agents.seats.answer(ask, { kind: 'deny' }), { ok: true })
    x.status = null; await x.round()
    assert.deepEqual(fields(), ['Bash', 'main'])
  }
})
