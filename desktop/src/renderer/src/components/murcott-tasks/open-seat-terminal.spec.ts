// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { webTerminalMirroredTabId } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'
import { useTaskTerminal } from './open-seat-terminal'

const mock = vi.hoisted(() => ({
  reveal: vi.fn(() => true),
  verify: vi.fn(async () => true),
  open: vi.fn(async () => ({ worktree: 'wt', tabId: 'dispatch', leafId: 'pane' })),
  tail: vi.fn(),
  views: new Set<() => void>(),
  state: {
    unifiedTabsByWorktree: {} as Record<string, unknown[]>,
    terminalLayoutsByTabId: {} as Record<string, unknown>
  }
}))
vi.mock('@/lib/workspace/activation/reveal-terminal-pane', () => ({
  revealTerminalPane: mock.reveal
}))
vi.mock('@/lib/task-catalog', () => ({
  openTaskTerminal: mock.open,
  readTerminalTail: mock.tail,
  canAskAside: mock.verify
}))
vi.mock('@/i18n/use-translate', () => ({ useTranslate: () => (_key: string, s: string) => s }))
vi.mock('./task-line-context', () => ({
  useTaskLineContext: () => ({ project: { environmentId: 'host', projectId: 'project' } })
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => mock.state } }))
vi.mock('@/store/use-app-store-keys', () => ({
  subscribeAppStoreKeys: (_keys: unknown, listener: () => void) => {
    mock.views.add(listener)
    return () => mock.views.delete(listener)
  }
}))

const id = webTerminalMirroredTabId('dispatch')
const mirror = (host = 'runtime:host', leaf = 'pane') => {
  mock.state.unifiedTabsByWorktree.wt = [
    { contentType: 'terminal', id, entityId: id, executionHostId: host }
  ]
  mock.state.terminalLayoutsByTabId[id] = { ptyIdsByLeafId: { [leaf]: 'pty' } }
  for (const listener of mock.views) {
    listener()
  }
}
const aside = { task: 'task', ref: 'round', aside: true } as const
beforeEach(() => {
  vi.useFakeTimers()
  mock.state = { unifiedTabsByWorktree: {}, terminalLayoutsByTabId: {} }
  vi.clearAllMocks()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  expect(mock.views.size).toBe(0)
})

it.each([aside, { task: 'task', ref: 'round' }, { task: 'task', cand: 'candidate' }])(
  'waits for the exact host tab and pane before leaving tasks for %o',
  async (target) => {
    const { result } = renderHook(() => useTaskTerminal(target))
    await act(async () => {
      const opening = result.current.open()
      await Promise.resolve()
      expect(mock.reveal).not.toHaveBeenCalled()
      mirror('runtime:elsewhere')
      mirror('runtime:host', 'unrelated')
      await Promise.resolve()
      expect(mock.reveal).not.toHaveBeenCalled()
      mirror()
      await opening
    })
    expect(mock.reveal).toHaveBeenCalledExactlyOnceWith({
      executionHostId: 'runtime:host',
      worktreeId: 'wt',
      tabId: id,
      leafId: 'pane'
    })
    expect(mock.open).toHaveBeenCalledTimes(1)
  }
)

it('keeps the question in place when the tab never appears', async () => {
  const { result } = renderHook(() => useTaskTerminal(aside))
  await act(async () => {
    const opening = result.current.open()
    await vi.advanceTimersByTimeAsync(11000)
    await opening
  })
  expect(mock.reveal).not.toHaveBeenCalled()
  expect(result.current.problem).toBeTruthy()
  expect(result.current.busy).toBe(false)
  expect(mock.tail).not.toHaveBeenCalled()
})

it('ignores a late tab after leaving the task', async () => {
  const { result, unmount } = renderHook(() => useTaskTerminal(aside))
  let opening: Promise<void> | undefined
  await act(async () => {
    opening = result.current.open()
  })
  unmount()
  mirror()
  await opening
  expect(mock.reveal).not.toHaveBeenCalled()
})

it('can immediately select the existing matching tab', async () => {
  mirror()
  const { result } = renderHook(() => useTaskTerminal(aside))
  await act(() => result.current.open())
  expect(mock.reveal).toHaveBeenCalledTimes(1)
  expect(result.current.problem).toBeNull()
})

it('stays in the task if the original program changed while waiting', async () => {
  mock.verify.mockResolvedValueOnce(false)
  const { result } = renderHook(() => useTaskTerminal(aside))
  await act(async () => {
    const opening = result.current.open()
    await Promise.resolve()
    mirror()
    await opening
  })
  expect(mock.reveal).not.toHaveBeenCalled()
  expect(mock.tail).not.toHaveBeenCalled()
  expect(result.current.problem).toContain('Nothing was sent')
})
