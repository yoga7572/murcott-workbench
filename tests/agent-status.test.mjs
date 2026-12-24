import test from 'node:test'
import assert from 'node:assert/strict'
import { agentStatus, face, seatStatus } from '../core/agent/status.mjs'

const pane = { tabId: 'tab', leafId: 'leaf', terminal: 'term_1', worktreeId: 'r::/w' }
// A row as the seat store has it today, and what the next version of it adds.
const today = { id: 'tab', handle: {}, hooks: true, state: 'idle', hookState: 'idle', sessionId: 's-1', promptId: null, fault: null, updatedAt: 50 }
const later = { ...today, stateSince: 40, prompt: '做\n  這個', lastMessage: '好了', transcriptPath: '/t.jsonl', cwd: '/w', model: 'm', permission: null, subagents: [] }
const of = (row, fields, runs) => agentStatus({ ...row, ...fields }, pane, runs)

test('every seat state has its word, or none', () => {
  const words = { busy: 'working', permission: 'waiting', blocked: 'blocked', idle: 'done', stuck: 'done', starting: null, unknown: null, ended: null, toString: null }
  for (const row of [today, later]) for (const [state, word] of Object.entries(words)) {
    assert.equal(of(row, { state })?.state ?? null, word, state)
  }
})
test('a row of today gives every required field; missing ones have stand-ins', () => {
  assert.deepEqual(of(today, {}), { state: 'done', prompt: '', updatedAt: 50, stateStartedAt: 50, stateHistory: [],
    agentType: 'claude', sessionBoundary: true, providerSession: { key: 'session_id', id: 's-1' },
    paneKey: 'tab:leaf', terminalHandle: 'term_1', worktreeId: 'r::/w', tabId: 'tab' })
  assert.equal('providerSession' in of(today, { sessionId: null }), false)
})
test('the new fields are used where a seat has them', () => {
  const s = of(later, { subagents: [{ id: 'a', agentType: 'Explore', startedAt: 7 }, { id: 'b', agentType: null, startedAt: 8 }] }, { model: 'm', effort: 'high' })
  assert.deepEqual([s.prompt, s.stateStartedAt, s.updatedAt, s.model, s.lastAssistantMessage], ['做 這個', 40, 50, 'm', '好了'])
  assert.deepEqual(s.providerSession, { key: 'session_id', id: 's-1', transcriptPath: '/t.jsonl', cwd: '/w', effort: 'high' })
  assert.deepEqual(s.subagents, [{ id: 'a', agentType: 'Explore', state: 'working', startedAt: 7 }, { id: 'b', state: 'working', startedAt: 8 }])
  assert.equal('subagents' in of(later, {}), false)
  assert.equal('lastAssistantMessage' in of(later, { state: 'busy' }), false, 'the last answer is not the one being written')
})
test('a permission is an approval card; a question is its own, or none when it was cut short', () => {
  const ask = (tool, input, state = 'permission') => of(later, { state, permission: { tool, input } })
  const card = ask('Bash', '{"command":"touch /a","description":"d"}')
  assert.deepEqual([card.toolName, card.toolInput], ['Bash', 'touch /a'])
  assert.deepEqual(JSON.parse(card.interactivePrompt), { approval: { tool: 'Bash', summary: 'touch /a' } })
  assert.deepEqual(JSON.parse(ask('Write', '{"content":"' + 'x'.repeat(4000)).interactivePrompt).approval.summary.length, 201)
  assert.equal(ask('AskUserQuestion', '{"questions":[1]}').interactivePrompt, '{"questions":[1]}')
  assert.equal('interactivePrompt' in ask('AskUserQuestion', '{"questions":[1'), false)
  assert.equal('interactivePrompt' in ask('Bash', '{}', 'busy'), false)
  assert.equal(of(today, { state: 'permission' }).state, 'waiting', 'a seat without the details still waits')
})
test('the row of a question is the question itself, and nobody is shown raw input', () => {
  const said = (tool, input) => of(later, { state: 'permission', permission: { tool, input } }).toolInput
  const whole = JSON.stringify({ questions: [{ question: '午餐吃麵還是飯？', header: '午餐', options: [{ label: '麵' }] }, { question: '幾點？' }] })
  assert.equal(said('AskUserQuestion', whole), '午餐吃麵還是飯？')
  assert.equal(said('AskUserQuestion', whole.slice(0, 40)), '午餐吃麵還是飯？')
  assert.equal(said('AskUserQuestion', '{"questions":['), undefined)
  assert.equal(said('Edit', '{"file_path":"/Users/a/long/way/note.txt","old_string":"x"}'), 'note.txt')
  assert.equal(said('Write', '{"file_path":"/Users/a/note.txt","content":"' + 'x'.repeat(4000)), 'note.txt')
  assert.equal(said('mcp__x__y', '{"who":"甲","n":1}'), 'who：甲 n：1')
  assert.equal(said('Bash', '{"command":"echo \\"a\\" b'), 'echo "a" b')
})
test('only what can be seen changes the face', () => {
  assert.equal(face(today), face({ ...today, updatedAt: 99, hookState: 'pending' }))
  assert.equal(face({ ...today, state: 'starting' }), null)
  assert.notEqual(face(later), face({ ...later, stateSince: 41 }))
  assert.notEqual(face(later, { model: 'm', effort: 'low' }), face(later, { model: 'm', effort: 'high' }))
})

test('a seat that is ready and was never asked anything is a session boundary, not a finished turn', () => {
  assert.equal(seatStatus(today).sessionBoundary, true)
  assert.equal(seatStatus({ ...today, prompt: 'say hi' }).sessionBoundary, undefined)
  assert.equal(seatStatus({ ...today, lastMessage: 'hi' }).sessionBoundary, undefined)
  assert.equal(seatStatus({ ...today, state: 'busy', hookState: 'busy' }).sessionBoundary, undefined)
})

test('a seat whose queue is held still shows what its program is doing', () => {
  const held = { ...today, state: 'stuck', fault: 'stop_failure', prompt: 'again' }
  assert.equal(seatStatus({ ...held, hookState: 'busy' }).state, 'working')
  assert.equal(seatStatus({ ...held, hookState: 'permission', permission: { tool: 'Bash', input: '{"command":"ls"}' } }).state, 'waiting')
  assert.equal(seatStatus({ ...held, hookState: 'idle' }).state, 'done')
  assert.equal(seatStatus({ ...held, hookState: 'ended' }).state, 'done')
})
