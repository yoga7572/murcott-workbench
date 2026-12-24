// @vitest-environment happy-dom
// This version has one window: a tab or a member let go outside it stays where it was.
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { dropTabOutsideWindow } from '@/components/tab-group/drag/tab-window-drop'
import { useBotSidebarReorder } from '@/components/bots/use-bot-sidebar-reorder'
import { useFloatingProjectGroupHeaderDrag } from '@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag'
import type { BotSidebarSelectionEntry } from '@/components/bots/use-bot-sidebar-selection'
import { dropOutsideWindow } from './window-drop'

vi.mock('@/components/sidebar/worktree-list/drag/use-floating-project-group-header-drag', () => ({
  useFloatingProjectGroupHeaderDrag: vi.fn(() => ({
    state: { draggingGroupId: null, previewOffsetsById: new Map(), dropIndicatorY: null },
    sessionRef: { current: null },
    onHandlePointerDown: () => null
  }))
}))

const originalApi = window.api
const dropTarget = vi.fn(async () => null)

beforeEach(() => {
  dropTarget.mockClear()
  Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
})
afterEach(() => {
  window.api = originalApi
})

const release = (clientX: number, clientY = 300): PointerEvent =>
  new PointerEvent('pointerup', {
    pointerType: 'mouse',
    clientX,
    clientY,
    screenX: clientX,
    screenY: clientY
  })
/** The page in the window has no `dropTarget`; the one it was made from has. */
const windows: [string, object][] = [
  ['without a way to find other windows', {}],
  ['with a way to find other windows', { dropTarget }]
]
const install = (ownership: object): void => {
  Reflect.set(window, 'api', { ownership })
}
const tab = {
  kind: 'tab',
  worktreeId: 'r::/w',
  groupId: 'g',
  unifiedTabId: 't',
  visibleTabId: 't',
  tabType: 'terminal',
  label: 'Terminal 1'
}

it.each(windows)('a release outside moves nothing, %s', async (_name, ownership) => {
  install(ownership)
  const move = vi.fn()
  for (const event of [release(1200), release(-5), release(500, -90)]) {
    expect(dropOutsideWindow(event, move)).toBe(true)
    // Taken: the strip then cancels the drag instead of using the place it last hovered.
    expect(dropTabOutsideWindow(event, tab)).toBe(true)
  }
  expect(dropOutsideWindow(release(500), move)).toBe(false)
  expect(dropTabOutsideWindow(release(500), tab)).toBe(false)
  await Promise.resolve()
  expect(dropTarget).not.toHaveBeenCalled()
  expect(move).not.toHaveBeenCalled()
})

const member = (id: string): BotSidebarSelectionEntry =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these fields before a drop
  ({
    kind: 'bot',
    id,
    bot: { id, hostId: 'local' },
    home: { id }
  }) as unknown as BotSidebarSelectionEntry

it.each(windows)('a member let go outside keeps its place, %s', (_name, ownership) => {
  install(ownership)
  const onWindowDrop = (entries: BotSidebarSelectionEntry[]) => {
    renderHook(() => useBotSidebarReorder(entries, { current: null }, true, true, () => {}))
    return vi.mocked(useFloatingProjectGroupHeaderDrag).mock.lastCall![0].onWindowDrop
  }
  const two = onWindowDrop([member('a'), member('b')])
  expect(two?.(release(-200), 'a')).toBe(true)
  expect(two?.(release(100), 'a')).toBe(false)
  // Alone it has nowhere to go, inside or outside.
  expect(onWindowDrop([member('a')])).toBeFalsy()
  expect(dropTarget).not.toHaveBeenCalled()
})
