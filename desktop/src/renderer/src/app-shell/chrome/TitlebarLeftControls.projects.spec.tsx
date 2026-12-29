// @vitest-environment happy-dom
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import murcottIcon from '../../../../../../web/icon.svg'
import type * as WorktreeActivation from '@/lib/workspace/activation/worktree-activation'
import type * as AppWindowChrome from './app-window-chrome'

const activate = vi.hoisted(() => vi.fn((_id: string, _options?: object) => true))
vi.mock('./app-window-chrome', async (original) => ({
  ...(await original<typeof AppWindowChrome>()),
  hasCustomTitleBar: false,
  hasMacTrafficLights: false
}))
vi.mock('@/lib/workspace/activation/worktree-activation', async (original) => ({
  ...(await original<typeof WorktreeActivation>()),
  activateAndRevealWorkspace: activate
}))

import { TooltipProvider } from '@/components/ui/tooltip'
import AddRepoDialog from '@/components/sidebar/project-admission/dialog/AddRepoDialog'
import { computeUnmountedSidebarRows } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { jumpToWorktreeIndexFromShortcut } from '@/hooks/app-commands/workspace-shortcut-ipc-bridge'
import {
  registerRuntimeTerminalTab,
  type RegisteredTerminalTab
} from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDefaultSettings } from '../../../../shared/murcott-profiles/constants'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { AppChromeLayout } from './use-app-chrome-layout'
import { TitlebarLeftControls } from './TitlebarLeftControls'

const calls: string[] = []
/** A window.api that answers nothing and writes down what it was asked. */
function silentApi(path = ''): unknown {
  return new Proxy(() => undefined, {
    get: (_target, key) => (key === 'then' ? undefined : silentApi(`${path}.${String(key)}`)),
    apply: () => {
      calls.push(path)
      return /\.on[A-Z]\w*$/.test(path) ? () => undefined : new Promise(() => undefined)
    }
  })
}

const repo = (id: string, displayName: string): Repo => ({
  id,
  path: `/work/${id}`,
  displayName,
  badgeColor: '#737373',
  addedAt: 1
})
const home = (repoId: string, slug = 'main', overrides = {}) =>
  makeWorktree({
    id: `${repoId}::/work/${repoId}/${slug}`,
    repoId,
    path: `/work/${repoId}/${slug}`,
    displayName: slug,
    hostId: 'local',
    ...overrides
  })
const orange = home('orange')
const pear = home('pear')
const pearSide = home('pear', 'side')
const apple = home('apple')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fields this component reads.
const layout = {
  titlebarLeftControlsRef: createRef<HTMLDivElement>(),
  leftTitlebarChromeLayout: { shouldMount: true, isFloating: false },
  isFullScreen: false,
  showSidebar: true,
  showTitlebarAppName: true,
  activeView: 'terminal'
} as unknown as AppChromeLayout

function show(changes: Partial<AppChromeLayout> = {}): void {
  render(
    <TooltipProvider>
      <TitlebarLeftControls layout={{ ...layout, ...changes }} />
      <AddRepoDialog />
    </TooltipProvider>
  )
}
const switcher = (): HTMLElement => screen.getByRole('button', { name: /^Switch project/ })
function openList(): HTMLElement {
  fireEvent.click(switcher())
  return screen.getByRole('combobox')
}
/** Puts a workspace in front, as going there does. */
const bringForward = (worktree: typeof pear, tabId: string | null = null): void =>
  act(() =>
    useAppStore.setState({
      activeRepoId: worktree.repoId,
      activeWorktreeId: worktree.id,
      activeWorkspaceKey: `worktree:${worktree.id}`,
      activeTabId: tabId,
      activeTabType: 'terminal'
    })
  )
const unmounts: (() => void)[] = []
/** A mounted terminal of that workspace; what comes back is where its keyboard input lands. */
function mountTerminal(worktree: typeof pear, tabId: string): HTMLTextAreaElement {
  const container = document.body.appendChild(document.createElement('div'))
  const textarea = container.appendChild(document.createElement('textarea'))
  const pane = { container, terminal: { textarea, focus: () => textarea.focus() } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the two calls that focusing a tab makes.
  const manager = { getActivePane: () => pane, getPanes: () => [pane] } as unknown as ReturnType<
    RegisteredTerminalTab['getManager']
  >
  const unregister = registerRuntimeTerminalTab({
    tabId,
    worktreeId: worktree.id,
    getManager: () => manager,
    getContainer: () => container,
    getPtyIdForPane: () => null,
    getTabWideAgentHintLeafId: () => null
  })
  unmounts.push(() => {
    unregister()
    container.remove()
  })
  return textarea
}
/** Counts the times the button itself gets the keyboard from here on. */
function watchButton(): () => number {
  let times = 0
  switcher().addEventListener('focus', () => (times += 1))
  return () => times
}
const settle = (): Promise<void> => act(() => new Promise<void>((done) => setTimeout(done, 60)))
const type = (box: HTMLElement, value: string): void =>
  void fireEvent.change(box, { target: { value } })
/** What it reads, without the project's letter mark. */
function wordsOf(element: HTMLElement): string {
  const copy = element.cloneNode(true)
  if (copy instanceof HTMLElement) {
    copy.querySelectorAll('[aria-hidden]').forEach((mark) => mark.remove())
  }
  return copy.textContent ?? ''
}
/** A row's project name and, under it, the workspace it would take you to, if it says one. */
function readRow(option: HTMLElement): { name: string; destination: string | null } {
  const label = option.querySelector(':scope > :not([aria-hidden])')
  const [first, second, ...rest] = label?.children ?? []
  const name = (first ?? label)?.textContent ?? ''
  const destination = second?.textContent ?? null
  // Nothing in a row goes unread.
  expect(rest).toEqual([])
  expect(wordsOf(option)).toBe(name + (destination ?? ''))
  return { name, destination }
}
const rows = (): string[] => screen.getAllByRole('option').map((option) => readRow(option).name)
/** The one row of that project; none or two is a failure. */
function rowOf(name: string): HTMLElement {
  const found = screen.getAllByRole('option').filter((option) => readRow(option).name === name)
  expect(found).toHaveLength(1)
  return found[0]
}
const dotIn = (name: string): string | null =>
  rowOf(name).querySelector('[data-project-attention]')?.getAttribute('data-project-attention') ??
  null

beforeEach(() => {
  calls.length = 0
  activate.mockClear()
  Object.defineProperty(window, 'api', { configurable: true, value: silentApi() })
  Element.prototype.scrollIntoView = () => undefined
  useAppStore.setState({
    settings: getDefaultSettings('/home/me'),
    groupBy: 'repo',
    projectOrderBy: 'manual',
    showSleepingWorkspaces: true,
    repos: [repo('orange', 'Orange Farm'), repo('pear', 'pear-shop'), repo('apple', 'Apple')],
    worktreesByRepo: { orange: [orange], pear: [pear, pearSide], apple: [apple] },
    activeRepoId: 'orange',
    activeWorktreeId: orange.id,
    activeWorkspaceKey: `worktree:${orange.id}`,
    activeWorkspaceExecutionHostId: 'local',
    activeView: 'terminal'
  })
})
afterEach(() => {
  cleanup()
  unmounts.splice(0).forEach((unmount) => unmount())
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('AC-1.1.3: the top left shows the Murcott picture beside the name', () => {
  show()
  const name = screen.getByLabelText('Murcott')
  expect(name.textContent).toBe('Murcott')
  const picture = name.querySelector('img')
  // Murcott's own icon, the one the web page uses, not the silhouette the client came with.
  expect(picture?.getAttribute('src')).toBe(murcottIcon)
})

it('AC-3.2.1: the button names the project in front and follows it', () => {
  show()
  expect(wordsOf(switcher())).toBe('Orange Farm')
  bringForward(pear)
  expect(wordsOf(switcher())).toBe('pear-shop')
  // A bot's chat belongs to no project.
  act(() => useAppStore.setState({ activeWorktreeId: null, activeWorkspaceKey: 'folder:bot-1' }))
  expect(wordsOf(switcher())).toBe('Choose a project')
})

it('AC-3.2.1: in the docked row the name keeps room of its own, however narrow or long', () => {
  show()
  const slot = switcher().parentElement
  // The column is as wide as this row needs: a fixed share keeps the name readable, and keeps the
  // column from changing width with the name.
  expect(slot?.className.split(' ')).toEqual(expect.arrayContaining(['w-0', 'min-w-20', 'flex-1']))
})

it('has no switcher where there is no sidebar for its list', () => {
  show({ showSidebar: false })
  expect(screen.queryByRole('button', { name: /^Switch project/ })).toBeNull()
})

it('AC-3.2.1: the list has the projects of the left sidebar in its order, folded and pinned ones too', () => {
  useAppStore.setState({
    collapsedGroups: new Set(['project:repo:pear', 'project:pear', 'repo:pear', 'pinned']),
    worktreesByRepo: {
      orange: [orange],
      pear: [pear, pearSide],
      apple: [{ ...apple, isPinned: true }]
    }
  })
  const sidebar = computeUnmountedSidebarRows(new Set()).flatMap((row) =>
    row.type === 'header' && row.icon.kind === 'project' ? [row.label] : []
  )
  expect(sidebar.length).toBeGreaterThan(1)
  show()
  openList()
  expect(rows()).toEqual(expect.arrayContaining(['Orange Farm', 'pear-shop', 'Apple']))
  expect(rows().filter((name) => sidebar.includes(name))).toEqual(sidebar)
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Escape' })
  act(() => useAppStore.setState({ groupBy: 'none' }))
  openList()
  expect(rows()).toHaveLength(3)
})

it('AC-3.2.2: typing leaves the names that contain it, whatever the case; Enter goes there', () => {
  show()
  const box = openList()
  type(box, 'SHOP')
  expect(rows()).toEqual(['pear-shop', 'New project “SHOP”…'])
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(activate).toHaveBeenCalledOnce()
  expect(activate.mock.calls[0]).toMatchObject([pear.id, { executionHostId: 'local' }])
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(useAppStore.getState().activeModal).not.toBe('add-repo')
})

it('AC-3.2.2: the arrows move, Escape closes without going anywhere', () => {
  show()
  let box = openList()
  fireEvent.keyDown(box, { key: 'Escape' })
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(activate).not.toHaveBeenCalled()
  box = openList()
  // It starts on the project in front.
  fireEvent.keyDown(box, { key: 'ArrowDown' })
  const next = readRow(screen.getByRole('option', { selected: true })).name
  expect(next).toBe(rows()[rows().indexOf('Orange Farm') + 1])
  fireEvent.keyDown(box, { key: 'Enter' })
  expect(activate).toHaveBeenCalledOnce()
})

it('goes to the workspace of the project that was looked at last', () => {
  useAppStore.setState({
    lastVisitedAtByWorktreeId: { [pear.id]: 10, [pearSide.id]: 20 },
    // A workspace named like its project is not said twice.
    worktreesByRepo: {
      orange: [orange],
      pear: [pear, pearSide],
      apple: [{ ...apple, displayName: 'Apple' }]
    }
  })
  show()
  openList()
  expect(screen.getAllByRole('option').map(readRow)).toEqual([
    { name: 'Orange Farm', destination: 'main' },
    { name: 'pear-shop', destination: 'side' },
    { name: 'Apple', destination: null }
  ])
  fireEvent.click(rowOf('pear-shop'))
  expect(activate.mock.calls[0]?.[0]).toBe(pearSide.id)
})

it('AC-3.2.3: Enter on a name no project has opens the add-project dialog with that name, and makes nothing', async () => {
  show()
  const box = openList()
  type(box, ' plum stand ')
  expect(rows()).toEqual(['New project “plum stand”…'])
  fireEvent.keyDown(box, { key: 'Enter' })
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByDisplayValue('plum stand')).toBeTruthy()
  expect(activate).not.toHaveBeenCalled()
  expect(calls.filter((call) => /repos\.(create|add|clone)$/.test(call))).toEqual([])
})

it('AC-3.2.3: a name some project already has is not offered as a new one', () => {
  show()
  type(openList(), 'apple')
  expect(rows()).toEqual(['Apple'])
})

it('AC-3.2.3: the dialog it opens keeps the keyboard; the button never takes it', async () => {
  show()
  const box = openList()
  const taken = watchButton()
  type(box, 'plum')
  fireEvent.keyDown(box, { key: 'Enter' })
  const dialog = await screen.findByRole('dialog')
  await settle()
  expect(dialog.contains(document.activeElement)).toBe(true)
  expect(taken()).toBe(0)
})

it('AC-3.2.3: a project the sidebar is not showing still has its name; it says so instead of offering a new one', () => {
  useAppStore.setState({ filterRepoIds: ['orange'] })
  show()
  const box = openList()
  expect(rows()).toEqual(['Orange Farm'])
  type(box, 'PEAR-shop')
  expect(screen.queryAllByRole('option')).toEqual([])
  expect(screen.getByRole('status').textContent).toBe(
    'There is already a project named “PEAR-shop”. The sidebar is not showing it.'
  )
  type(box, 'pear')
  expect(rows()).toEqual(['New project “pear”…'])
  expect(screen.queryByRole('status')).toBeNull()
})

it('AC-3.2.2: Enter hands the keyboard to the terminal it goes to, not to the button', async () => {
  const terminal = mountTerminal(pear, 'pear-tab')
  activate.mockImplementationOnce(() => {
    bringForward(pear, 'pear-tab')
    return true
  })
  show()
  const box = openList()
  const taken = watchButton()
  type(box, 'pear')
  fireEvent.keyDown(box, { key: 'Enter' })
  await settle()
  expect(document.activeElement).toBe(terminal)
  expect(taken()).toBe(0)
})

it('AC-3.2.2: Escape gives the keyboard back to the button', async () => {
  show()
  const box = openList()
  const taken = watchButton()
  fireEvent.keyDown(box, { key: 'Escape' })
  await settle()
  expect(taken()).toBe(1)
})

it('AC-3.2.4: Cmd+digit still goes to the workspace of that row, and puts the list away', () => {
  show()
  openList()
  act(() => jumpToWorktreeIndexFromShortcut(1))
  expect(activate.mock.calls[0]?.[0]).toBe(pear.id)
  bringForward(pear)
  expect(screen.queryByRole('combobox')).toBeNull()
})

it('AC-3.2.4: Cmd+digit out of the open list types into that terminal, and the list stays away on the way back', async () => {
  const terminals = [mountTerminal(orange, 'orange-tab'), mountTerminal(pear, 'pear-tab')]
  show()
  openList()
  const taken = watchButton()
  bringForward(pear, 'pear-tab')
  await settle()
  expect(document.activeElement).toBe(terminals[1])
  expect(taken()).toBe(0)
  terminals[0]?.focus()
  bringForward(orange, 'orange-tab')
  await settle()
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(document.activeElement).toBe(terminals[0])
})

function agent(state: 'blocked' | 'waiting' | 'working'): void {
  useAppStore.setState({
    tabsByWorktree: {
      [pearSide.id]: [
        makeTab({ id: 'seat', worktreeId: pearSide.id, ptyId: 'pty', title: 'Shell' })
      ]
    },
    ptyIdsByTabId: { seat: ['pty'] }
  })
  useAppStore
    .getState()
    .setAgentStatus('seat:1', { state, prompt: 'x', agentType: 'claude' }, undefined, undefined, {
      tabId: 'seat',
      worktreeId: pearSide.id
    })
}

it('AC-3.2.5: the project whose agent waits for the person carries the waiting dot, live', () => {
  show()
  openList()
  expect(dotIn('pear-shop')).toBeNull()
  act(() => agent('blocked'))
  expect(dotIn('pear-shop')).toBe('waiting')
  expect(dotIn('Apple')).toBeNull()
  expect(within(rowOf('pear-shop')).getByLabelText('An agent is waiting for you')).toBeTruthy()
  act(() => agent('working'))
  expect(dotIn('pear-shop')).toBeNull()
})

it('AC-3.2.5: a prompt only the terminal title reports carries the waiting dot too', () => {
  show()
  openList()
  act(() =>
    useAppStore.setState({
      tabsByWorktree: {
        [pearSide.id]: [
          makeTab({ id: 'seat', worktreeId: pearSide.id, ptyId: 'pty', title: 'Shell' })
        ]
      },
      ptyIdsByTabId: { seat: ['pty'] },
      runtimePaneTitlesByTabId: { seat: { 1: 'Claude Code - action required' } }
    })
  )
  expect(dotIn('pear-shop')).toBe('waiting')
  act(() => useAppStore.setState({ runtimePaneTitlesByTabId: { seat: { 1: 'Shell' } } }))
  expect(dotIn('pear-shop')).toBeNull()
})

it('AC-3.2.6: the project with something finished and not looked at carries the other dot until it is', () => {
  const pears = (isUnread: boolean) => ({
    ...useAppStore.getState().worktreesByRepo,
    pear: [pear, { ...pearSide, isUnread }]
  })
  useAppStore.setState({ worktreesByRepo: pears(true) })
  show()
  openList()
  expect(dotIn('pear-shop')).toBe('finished')
  // Marking a workspace unread by hand lights it too, so the words claim no more than that.
  expect(
    within(rowOf('pear-shop')).getByLabelText('Something in this project is unread')
  ).toBeTruthy()
  expect(dotIn('Orange Farm')).toBeNull()
  act(() => agent('blocked'))
  expect(dotIn('pear-shop')).toBe('waiting')
  act(() => agent('working'))
  expect(dotIn('pear-shop')).toBe('finished')
  act(() => useAppStore.setState({ worktreesByRepo: pears(false) }))
  expect(dotIn('pear-shop')).toBeNull()
})
