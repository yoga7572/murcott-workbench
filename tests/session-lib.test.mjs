import test from 'node:test'
import assert from 'node:assert/strict'
import * as lib from '../core/session/lib/session-lib.generated.mjs'

// The generated library is the page's own session code. These checks only prove that it loads on
// plain Node and that its shapes can be asked; behaviour belongs to the code it was built from.
const row = body => ({ itemId: 'i1', revision: 1, sequence: 1, observedAt: 1, body })
const takes = body => lib.journalSchemas.AgentJournalRenderItemSchema.safeParse(row(body)).success

test('a record row is checked by the schema the page reads it with', () => {
  assert.ok(takes({ kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'pong' }] }))
  assert.ok(takes({ kind: 'turn', turnId: 't1', state: 'running' }))
  assert.ok(takes({ kind: 'status', text: 'waiting in the terminal' }))
  assert.ok(!takes({ kind: 'message', role: 'assistant', blocks: [{ kind: 'text', text: 'pong' }] }))
  assert.ok(!lib.journalSchemas.AgentJournalRenderItemSchema.safeParse({ body: { kind: 'status', text: 'x' } }).success)
})

test('the page\'s merge keeps one row per item, the newest revision, in order', () => {
  const first = [row({ kind: 'turn', turnId: 't1', state: 'running' })]
  const later = [{ ...row({ kind: 'turn', turnId: 't1', state: 'completed' }), revision: 2 }]
  const merged = lib.historyState.mergeItems(first, later, [])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].body.state, 'completed')
})
