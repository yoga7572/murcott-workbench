// @vitest-environment happy-dom
// A seat whose last turn failed, from the program's own hook in the host to what the person sees: the
// project's card, the bot's row and the right panel. The host half is the real one (core/agent, core/pane).
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { isAgentRowUnvisited } from '@/components/sidebar/workspace-card/activity/worktree-card-agent-ack-inputs'
import { CompactAgentRow } from '@/components/sidebar/workspace-card/activity/worktree-card-compact-agent-row'
import { buildWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/worktree-agent-rows'
import { WorktreeCardStatusSlot } from '@/components/sidebar/workspace-card/surface/WorktreeCardStatusSlot'
import { TooltipProvider } from '@/components/ui/tooltip'
import { resetWebSessionTabsSyncTestState } from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { applyWebSessionTabsSnapshot } from '@/runtime/web-session-tabs-sync/snapshots/snapshot-api'
import { applyWebSessionTabsStorePatch } from '@/runtime/web-session-tabs-sync/snapshots/store-patch'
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
  const never = (): Promise<never> => new Promise(() => {})
  Reflect.set(window, 'api', {
    runtime: { call: never },
    folderWorkspaces: { update: never, list: never }
  })
  useAppStore.setState(useAppStore.getInitialState(), true)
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
        const told = { ...snapshot, worktree: seat.worktree }
        applyWebSessionTabsStorePatch(
          (state) => applyWebSessionTabsSnapshot(state, told, 'local-host'),
          { frames: [] },
          told,
          false,
          [seat.worktree]
        )()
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

/** What each of the three places says now; `line` is the agent's own line under the project's card. */
function shown(): { project: string; line: string; row: string; panel: string } {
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
  const [agent] = buildWorktreeAgentRows({
    tabs: [],
    entries: [...useAppStore.getState().agentStatusByPaneKey.values()].filter(
      (entry) => entry.worktreeId === PROJECT
    ),
    now: Date.now()
  })
  return {
    line: agent
      ? draw(
          <CompactAgentRow
            agent={agent}
            now={Date.now()}
            onActivate={() => {}}
            isUnvisited={isAgentRowUnvisited(
              agent,
              useAppStore.getState().acknowledgedAgentsByPaneKey[agent.paneKey] ?? 0
            )}
          />
        )
      : '',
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

/** The news of a finished or failed turn arrived while the person looked elsewhere. */
function unreadHome(): { paneKey: string; flag: () => boolean; marks: () => string[] } {
  const paneKey = [...useAppStore.getState().agentStatusByPaneKey.values()].find(
    (entry) => entry.worktreeId === HOME
  )!.paneKey
  useAppStore.getState().markAgentAttentionUnread({
    workspaceId: HOME,
    subjectKey: paneKey,
    reason: 'agent-completion'
  } as never)
  return {
    paneKey,
    flag: () => useAppStore.getState().folderWorkspaces[0]!.isUnread,
    marks: () => Object.keys(useAppStore.getState().unreadAgentCompletionPanes)
  }
}

it('a failure the person has seen to is no finished turn: plain idle, nothing unread, no old answer', async () => {
  const a = await places()
  await a.turn()
  await a.turn(failures.dropped)
  const news = unreadHome()
  expect([news.flag(), news.marks()]).toEqual([true, [news.paneKey]])
  for (const id of a.ids) {
    await a.seats.resume(id)
  }
  await a.sync()
  expect([news.flag(), news.marks()]).toEqual([false, []])
  const { project, line, row, panel } = shown()
  expect(project).toBe('Active')
  expect(line).toContain('Idle')
  expect(`${project}${line}${row}`).not.toMatch(/Done|Unread|done/)
  expect(panel).toContain('Idle')
})

it('a failure of before the window was opened again is still one in all three places, and unread goes with it', async () => {
  const a = await places()
  // The seat has begun no turn itself; the chat it took over says how the last one ended.
  let failed: { kind: string } | null = { kind: 'timeout' }
  a.agents.failures(() => failed)
  a.ids.forEach((id) => a.agents.look(id))
  await a.sync()
  useAppStore.setState({ folderWorkspaces: [{ ...home, isUnread: true }] })
  const before = shown()
  expect(before.project).toBe('Failed')
  for (const place of [before.line, before.row, before.panel]) {
    expect(place).toContain('Last turn failed')
  }
  failed = null
  a.ids.forEach((id) => a.agents.look(id))
  await a.sync()
  expect(useAppStore.getState().folderWorkspaces[0]!.isUnread).toBe(false)
  const { project, line, row, panel } = shown()
  expect(`${project}${line}${row}${panel}`).not.toMatch(/ailed|Done|Unread/)
})

it('while its CLI is started again to send what waits, every place says that it works', async () => {
  const a = await places()
  await a.turn(failures.dropped)
  await a.hook('SessionEnd', { reason: 'other' })
  a.agents.startsAgain(() => true)
  a.ids.forEach((id) => a.agents.look(id))
  await a.sync()
  const { project, line, row, panel } = shown()
  expect(project).toBe('Working')
  expect(line).not.toBe('')
  expect(panel).toContain('Working')
  expect(`${project}${line}${row}${panel}`).not.toMatch(/Idle|ailed/)
})

it('a turn the person stopped is no finished turn either', async () => {
  const a = await places()
  await a.turn()
  const news = unreadHome()
  await a.hook('UserPromptSubmit', { prompt_id: 'long', prompt: 'write a lot' })
  await a.hook('Interrupt', { prompt_id: 'long', source: 'user', reason: 'stop' })
  expect([news.flag(), news.marks()]).toEqual([false, []])
  const { project, line, row, panel } = shown()
  expect(project).toBe('Active')
  expect(line).toContain('Idle')
  expect(`${project}${line}${row}`).not.toMatch(/Done|Unread|done/)
  expect(panel).toContain('Idle')
})

it('what the person marked unread, and what the host took back by itself, stays unread', async () => {
  const a = await places()
  await a.turn(failures.dropped)
  const news = unreadHome()
  useAppStore.getState().setWorkspaceUnreadByUser(HOME, true, 'local')
  for (const id of a.ids) {
    await a.seats.resume(id)
  }
  await a.sync()
  expect(news.flag()).toBe(true)

  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() })
  const b = await places()
  const resetsAt = Date.now() + 3_600_000
  b.agents.failures(() => ({ kind: 'usage', resetsAt }))
  await b.turn(failures.usage)
  const limit = unreadHome()
  vi.setSystemTime(resetsAt + 1000)
  await b.sync()
  expect(shown().project).not.toContain('Usage limit')
  expect(limit.flag()).toBe(true)
})

it('the dot at the picture says what the words beside it say while a turn runs', async () => {
  const a = await places()
  await a.hook('UserPromptSubmit', { prompt_id: 'q', prompt: 'go' })
  const { panel } = shown()
  expect(panel).toContain('1 working')
  expect(panel).toContain('Working')
  expect(panel).not.toContain('Idle')
})

it('a failed turn is written out in the row of the bot, not only marked on its picture', async () => {
  const a = await places()
  await a.turn(failures.dropped)
  const view = render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <BotRow bot={bot} home={home} isActive={false} onOpen={() => {}} />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
  expect(view.container.textContent).toContain('Last turn failed')
})

it('a usage limit is written out in the row of the bot, in the words of the panel', async () => {
  const a = await places()
  const visible = (node: React.ReactNode): string => {
    const view = render(
      <ConfirmationDialogProvider>
        <TooltipProvider>{node}</TooltipProvider>
      </ConfirmationDialogProvider>
    )
    const text = view.container.textContent ?? ''
    view.unmount()
    return text
  }
  const row = (): string =>
    visible(<BotRow bot={bot} home={home} isActive={false} onOpen={() => {}} />)
  await a.turn(failures.usage)
  expect(row()).toContain('Usage limit reached')
  expect(visible(<Panel />)).toContain('Usage limit reached')
  // With a time to it, both say the time.
  a.agents.failures(() => ({ kind: 'usage', resetsAt: Date.now() + 3 * 3_600_000 }))
  await a.turn(failures.usage)
  const [said] = row().match(/Hit limit · resets .*\d/) ?? []
  expect(said).toBeTruthy()
  expect(visible(<Panel />)).toContain(said)
  await a.hook('UserPromptSubmit', { prompt_id: 'again', prompt: 'more' })
  expect(row()).not.toMatch(/limit/)
})
