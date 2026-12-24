// @vitest-environment happy-dom
// A seat whose last turn failed, from the program's own hook in the host to what the person sees: the
// project's card, the bot's row and the right panel. The host half is the real one (core/agent, core/pane).
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { WorktreeCardStatusSlot } from '@/components/sidebar/workspace-card/surface/WorktreeCardStatusSlot'
import { TooltipProvider } from '@/components/ui/tooltip'
import { resetWebSessionTabsSyncTestState } from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { applyWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { useAppStore } from '@/store'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { useBotPictureSetting } from '../settings/bots/use-bot-picture-setting'
import { BotPanelHeader } from './BotPanelHeader'
import { BotRow } from './BotRow'
import { readBotNow } from './use-bot-now'

import { world } from '../../../../../../tests/agent-fixtures/world.mjs'
import { failures } from '../../../../../../tests/session-fixtures/failures.mjs'

const HOME = 'folder:fw-ada'
const PROJECT = 'r::/w'
const bot = {
  id: 'ada',
  name: 'Ada',
  hostId: 'local',
  folder: 'ada',
  folderWorkspaceId: 'fw-ada',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  chatSessionId: 'chat-ada',
  createdAt: 1,
  updatedAt: 1
} as unknown as Bot
const home = makeFolderWorkspace({ id: 'fw-ada', folderPath: '/bots/ada' })

beforeEach(() => {
  resetWebSessionTabsSyncTestState()
  Reflect.set(window, 'api', { runtime: { call: () => new Promise(() => {}) } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  Reflect.deleteProperty(window, 'api')
})

/** One seat in each place, and the page drawn from what the host says of them. */
async function places() {
  const x = await world({ after: onTestFinished })
  const seats: { worktree: string; id: string }[] = []
  for (const id of [HOME, PROJECT]) {
    const { tab } = await x.tabs.createTerminal({
      worktree: `id:${id}`,
      agent: 'claude',
      launchAgent: 'claude',
      viewMode: 'terminal'
    })
    seats.push({ worktree: id, id: tab.parentTabId })
  }
  const sync = async (): Promise<void> => {
    await x.round()
    act(() => {
      for (const seat of seats) {
        const snapshot = x.tabs.list({ worktree: `id:${seat.worktree}` })
        useAppStore.setState((state) =>
          applyWebSessionTabsSnapshot(state, { ...snapshot, worktree: seat.worktree }, 'local-host')
        )
      }
    })
  }
  const hook = async (name: string, fields: object): Promise<void> => {
    seats.forEach((seat) => x.hook(seat.id, name, fields))
    await sync()
  }
  await hook('SessionStart', { source: 'startup' })
  useAppStore.setState({ folderWorkspaces: [home] })
  let turns = 0
  return {
    agents: x.agents,
    seats: x.agents.seats,
    ids: seats.map((seat) => seat.id),
    sync,
    hook,
    async turn(failure?: { hook: object }) {
      const prompt_id = `p${++turns}`
      await hook('UserPromptSubmit', { prompt_id, prompt: 'go' })
      await hook(failure ? 'StopFailure' : 'Stop', {
        prompt_id,
        ...(failure ? failure.hook : { last_assistant_message: 'done' })
      })
    }
  }
}

const words = (node: Element): string =>
  [
    node.textContent ?? '',
    ...[...node.querySelectorAll('[aria-label],[title]')].map(
      (e) => `${e.getAttribute('aria-label') ?? ''} ${e.getAttribute('title') ?? ''}`
    )
  ].join(' | ')

const needsYou = (): number => readBotNow(bot, useAppStore as unknown as AppStateView).needsYou

function Panel(): React.JSX.Element {
  const picture = useBotPictureSetting(bot, async () => null)
  return <BotPanelHeader bot={bot} now={{ needsYou: 0, working: 0 }} picture={picture} />
}

/** What each of the three places says now. */
function shown(): { project: string; row: string; panel: string } {
  const draw = (node: React.ReactNode): string => {
    const view = render(
      <ConfirmationDialogProvider>
        <TooltipProvider>{node}</TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const text = words(view.container)
    view.unmount()
    return text
  }
  return {
    project: draw(
      <WorktreeCardStatusSlot
        worktreeId={PROJECT}
        showStatus
        showUnreadAction={false}
        isUnread={false}
        unreadTooltip=""
        onToggleUnread={() => {}}
        onPointerDown={() => {}}
      />
    ),
    row: draw(<BotRow bot={bot} home={home} isActive={false} onOpen={() => {}} />),
    panel: draw(<Panel />)
  }
}

it('tells a failed turn, a usage limit and a question apart in all three places', async () => {
  const a = await places()
  await a.turn()
  expect(shown()).toMatchObject({ project: 'Done', panel: expect.stringContaining('Idle') })
  for (const failure of [failures.dropped, failures.idle]) {
    await a.turn(failure)
    const { project, row, panel } = shown()
    expect(project).toBe('Failed')
    expect(row).toContain('Failed')
    expect(panel).toContain('Last turn failed')
    expect(panel).not.toContain('Idle')
  }
  expect(needsYou()).toBe(0)
  await a.turn(failures.usage)
  const { project, row, panel } = shown()
  expect(project).toContain('Usage limit reached')
  expect(row).toContain('Usage limit reached')
  expect(panel).toContain('Usage limit reached')
  expect(`${project}${row}${panel}`).not.toMatch(/Failed|failed|Idle|Needs|Waiting/)
  expect(needsYou()).toBe(0)
  await a.hook('UserPromptSubmit', { prompt_id: 'q', prompt: 'go' })
  await a.hook('PermissionRequest', {
    prompt_id: 'q',
    tool_name: 'Bash',
    tool_input: { command: 'ls' }
  })
  expect(shown().project).toBe('Needs permission')
  expect(needsYou()).toBe(1)
})

it('the mark goes when messages are taken again and when the person speaks', async () => {
  const a = await places()
  for (const failure of [failures.dropped, failures.usage]) {
    await a.turn(failure)
    expect(shown().project).toMatch(/Failed|Usage limit/)
    for (const id of a.ids) {
      await a.seats.resume(id)
    }
    await a.sync()
    const after = shown()
    expect(`${after.project}${after.row}${after.panel}`).not.toMatch(/ailed|Usage limit/)
  }
  await a.turn(failures.usage)
  await a.hook('UserPromptSubmit', { prompt_id: 'typed', prompt: 'more' })
  const after = shown()
  expect(after.project).toBe('Working')
  expect(`${after.row}${after.panel}`).not.toMatch(/ailed|Usage limit/)
})

it('stands for as long as the host holds the seat, and a usage limit goes at its reset', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  const a = await places()
  const resetsAt = Date.now() + 3 * 3_600_000
  a.agents.failures(() => ({ kind: 'usage', resetsAt }))
  await a.turn(failures.usage)
  vi.setSystemTime(resetsAt - 60_000)
  expect(shown().project).toContain('Usage limit reached')
  expect(shown().row).toContain('Usage limit reached')
  vi.setSystemTime(resetsAt + 1000)
  await a.sync()
  const after = shown()
  expect(`${after.project}${after.row}${after.panel}`).not.toContain('Usage limit')
})
