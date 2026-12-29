import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { homeLines, homeRowLine } from './local-home-lines'

const base: AgentSessionStatusSummary = {
  agent: 'claude',
  sessionId: 'a',
  workspaceId: 'a',
  status: 'idle',
  updatedAt: 10,
  lastAssistantMessage: 'First\nreply',
  latestPrompt: 'private'
}
it('selects the exact Home, keeps the latest reply and ignores room sessions', () => {
  const before = homeLines(new Map(), {
    type: 'snapshot',
    sessions: [base, { ...base, sessionId: 'bot-group-member-b' }]
  })
  expect([...before.keys()]).toEqual(['a'])
  expect(homeRowLine(before.get('a')!, null, false)).toEqual({
    kind: 'activity',
    place: null,
    text: 'First reply',
    at: 10
  })
  expect(homeLines(before, { type: 'status', session: base })).toBe(before)
  expect(homeLines(before, { type: 'removed', sessionIds: ['a'] }).size).toBe(0)
  expect(homeLines(before, { type: 'end' }).size).toBe(0)
  expect(homeRowLine(before.get('a')!, null, false, true)).toBeNull()
  const note = homeLines(before, {
    type: 'status',
    session: { ...base, lastAssistantMessage: '### 松灣紀錄\n下一步' }
  })
  expect(note.get('a')?.text).toBe('松灣紀錄 下一步')
  expect(homeRowLine(before.get('a')!, { kind: 'needYouElsewhere', count: 1 }, true)?.kind).toBe(
    'needYouElsewhere'
  )
})
it('uses a pending question, never an earlier answer or a tool command', () => {
  const current = {
    ...base,
    status: 'attention' as const,
    awaitsBlockingQuestion: { text: 'Which pier?' }
  }
  const before = homeLines(new Map(), { type: 'status', session: current })
  expect(homeRowLine(before.get('a')!, null, true, true)).toMatchObject({ text: 'Which pier?' })
  expect(homeRowLine(before.get('a')!, { kind: 'needYouElsewhere', count: 2 }, true)).toMatchObject(
    { text: 'Which pier?' }
  )
  for (const session of [
    { ...base, status: 'attention' as const, awaitsApproval: { tool: 'Bash', input: 'private' } },
    { ...base, status: 'working' as const },
    { ...base, turnOutcome: 'failure' as const },
    { ...base, usageLimitStop: { resetsAt: null } }
  ]) {
    expect(homeLines(before, { type: 'status', session }).size).toBe(0)
  }
})
