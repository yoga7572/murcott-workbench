// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import { readBotNow } from './use-bot-now'

const rows = vi.hoisted(() => ({ byWorkspace: {} as Record<string, { state: string }[]> }))
vi.mock(
  '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors',
  async (real) => ({
    ...(await real<object>()),
    selectLiveAgentStatusEntriesForWorktree: (_state: unknown, id: string) =>
      rows.byWorkspace[id] ?? []
  })
)

const bot = {
  id: 'b',
  hostId: 'runtime:h',
  chatSessionId: 's',
  folderWorkspaceId: 'ada',
  members: []
} as unknown as Bot
const chat = new Map<string, { state: string }>()
const view = {
  getState: () => ({ agentStatusByPaneKey: chat })
} as unknown as AppStateView

it('reads a chat that waits in its own terminal as needing the person', () => {
  const now = (): [number, (string | undefined)[]] => {
    const read = readBotNow(bot, view)
    return [read.needsYou, read.needs.map((need) => need.kind)]
  }
  expect(now()).toEqual([0, []])
  for (const state of ['waiting', 'blocked']) {
    rows.byWorkspace = { 'folder:ada': [{ state }] }
    expect(now()).toEqual([1, ['chat']])
  }
  rows.byWorkspace = {
    'folder:ada': [{ state: 'working' }],
    'folder:other': [{ state: 'waiting' }]
  }
  expect(now()).toEqual([0, []])
})
