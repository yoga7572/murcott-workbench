import { it, expect } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { roomActivity, updateRoomSessions } from './local-room-activity'
import { approvalJournalOptionLabel } from '../../../../shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import { sayNativeChatApprovalEnglish } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'

const key = (id: string) => `bot-group-member-${id}`
const session = (id: string, botId = 'A') => ({ botId, sessionId: key(id) })
const group = {
  id: 'garden',
  members: [session('a1'), session('b1', 'B')],
  threads: [{ id: 'side', createdAt: 3, members: [session('a2')], formerSessionIds: [key('gone')] }]
}
const live = (
  id: string,
  status: AgentSessionStatusSummary['status']
): AgentSessionStatusSummary => ({
  sessionId: key(id),
  status,
  updatedAt: 1234,
  agent: 'claude',
  workspaceId: 'garden',
  latestPrompt: 'hello'
})
it('keeps parallel requests separate even from the same bot, and drops a resolved one', () => {
  const status = updateRoomSessions(null, {
    type: 'snapshot',
    sessions: [
      live('a1', 'attention'),
      live('a2', 'attention'),
      live('b1', 'working'),
      live('gone', 'attention'),
      { ...live('home', 'attention'), sessionId: 'home' }
    ]
  })
  expect(status?.has('home')).toBe(false)
  expect(roomActivity(group, status)).toEqual([
    { ...session('a1'), state: 'waiting', roomId: 'garden' },
    { ...session('a2'), state: 'waiting', roomId: 'side' },
    { ...session('b1', 'B'), state: 'working', roomId: 'garden' }
  ])
  const one = updateRoomSessions(status, { type: 'status', session: live('a2', 'idle') })
  const two = updateRoomSessions(one, { type: 'removed', sessionIds: [key('b1')] })
  expect(roomActivity(group, two)).toEqual([
    { ...session('a1'), state: 'waiting', roomId: 'garden' }
  ])
  expect(updateRoomSessions(two, { type: 'status', session: live('a1', 'attention') })).toBe(two)
  expect(updateRoomSessions(two, { type: 'end' })).toBeNull()
  expect(roomActivity(group, updateRoomSessions(two, { type: 'snapshot', sessions: [] }))).toEqual(
    []
  )
})
it('keeps a held failure separate from a request', () => {
  const result = updateRoomSessions(null, {
    type: 'status',
    session: { ...live('a1', 'idle'), turnOutcome: 'failure' }
  })
  expect(roomActivity(group, result)[0]?.state).toBe('check')
})

it('only translates the exact terminal choice that the local host wrote', () => {
  const theirs = { id: 'terminal', label: 'Another choice' }
  expect(approvalJournalOptionLabel(theirs, sayNativeChatApprovalEnglish)).toBe('Another choice')
  expect(
    approvalJournalOptionLabel({ ...theirs, label: '改到終端回答' }, sayNativeChatApprovalEnglish)
  ).toBe('Answer in terminal')
})
