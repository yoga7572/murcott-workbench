import { expect, it, vi } from 'vitest'
import { getDefaultNotificationSettings } from '../../../../../shared/notifications/notification-settings-defaults'
import type { NotificationDispatchRequest } from '../../../../../shared/notifications/notification-settings-types'
import { chatPaneKey } from '../../../../../shared/agent-session/view/chat-pane-address'
import { createWindowNotificationDispatch, notificationTarget } from './web-notifications-api'

const LEAF = '11111111-1111-4111-8111-111111111111'
const finished: NotificationDispatchRequest = {
  source: 'agent-task-complete',
  notificationId: 'n1',
  worktreeId: 'w',
  worktreeLabel: 'garden',
  paneKey: `tab:${LEAF}`,
  agentType: 'claude',
  agentState: 'done',
  agentLastAssistantMessage: 'All planted'
}
function setup({ inFront = false, settings = {}, outcome = { delivered: true } as const } = {}) {
  let now = 1_000_000
  const notify = vi.fn(async (_request: { title: string; body: string }) => outcome)
  const dispatch = createWindowNotificationDispatch({
    bridge: { inFront: async () => inFront, notify },
    readSettings: () => ({ ...getDefaultNotificationSettings(), ...settings }),
    now: () => now
  })
  return { notify, dispatch, later: (ms: number) => (now += ms) }
}

it('says who finished and what it said, and where a click leads', async () => {
  const { notify, dispatch } = setup()
  expect(await dispatch(finished)).toEqual({ delivered: true })
  const sent = notify.mock.calls[0][0]
  expect(sent).toMatchObject({
    id: 'n1',
    silent: false,
    target: { worktreeId: 'w', paneKey: finished.paneKey, isChat: false }
  })
  expect(`${sent.title} ${sent.body}`).toContain('garden')
  expect(sent.body).toContain('All planted')
})

it('stays quiet for what the person looks at, and for nothing else', async () => {
  const looking = setup({ inFront: true })
  expect(await looking.dispatch({ ...finished, isActiveWorktree: true })).toEqual({
    delivered: false,
    reason: 'suppressed-focus'
  })
  expect(await looking.dispatch(finished)).toEqual({ delivered: true })
  expect(await setup().dispatch({ ...finished, isActiveWorktree: true })).toEqual({ delivered: true })
})

it('follows the settings', async () => {
  const off = setup({ settings: { enabled: false } })
  expect(await off.dispatch(finished)).toEqual({ delivered: false, reason: 'disabled' })
  const some = setup({ settings: { agentTaskComplete: false } })
  expect(await some.dispatch(finished)).toEqual({ delivered: false, reason: 'source-disabled' })
  expect(await some.dispatch({ ...finished, agentState: 'waiting' })).toEqual({ delivered: true })
  expect(off.notify).not.toHaveBeenCalled()
})

it('drops the same news twice, but not another seat, nor one that starts to wait', async () => {
  const { dispatch, later } = setup()
  await dispatch(finished)
  expect(await dispatch(finished)).toEqual({ delivered: false, reason: 'cooldown' })
  expect(await dispatch({ ...finished, agentState: 'waiting' })).toEqual({ delivered: true })
  expect(await dispatch({ ...finished, paneKey: `other:${LEAF}` })).toEqual({ delivered: true })
  later(60_000)
  expect(await dispatch(finished)).toEqual({ delivered: true })
})

it('passes on that macOS refused', async () => {
  const outcome = { delivered: false, reason: 'blocked-by-system' } as const
  const { dispatch } = setup({ outcome: outcome as never })
  expect(await dispatch(finished)).toEqual(outcome)
})

it('leads to a chat as a chat, and nowhere when no tab is named', () => {
  const paneKey = chatPaneKey('s1')
  expect(notificationTarget({ worktreeId: 'w', paneKey })).toEqual({
    worktreeId: 'w',
    paneKey,
    isChat: true
  })
  expect(notificationTarget({ worktreeId: 'w' })).toBeNull()
  expect(notificationTarget({ worktreeId: 'w', paneKey: 'nonsense' })).toBeNull()
})
