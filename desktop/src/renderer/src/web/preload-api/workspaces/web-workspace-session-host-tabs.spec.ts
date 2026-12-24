// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { buildMirroredTerminalTabs } from '../../../runtime/web-session-tabs-sync/tab-projection/terminal-build'
import { flushHostCopy, installHostCopy, uninstallHostCopyForTests } from '../preferences/host-copy'
import { SESSION_STORAGE_KEY } from '../web-storage'
import { createWebWorkspaceSessionApi } from './web-workspace-session-api'

// The host's tab book says what a tab is called, its colour, its pin and its split. The page sends its
// own workspace session to the host as well (host-copy.ts), so that one must never bring tabs back.

// happy-dom hands its storage methods another `this` than a browser does.
class BrowserStorage {
  private readonly kept = new Map<string, string>()
  get length(): number {
    return this.kept.size
  }
  key(index: number): string | null {
    return [...this.kept.keys()][index] ?? null
  }
  getItem(key: string): string | null {
    return this.kept.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.kept.set(key, value)
  }
  removeItem(key: string): void {
    this.kept.delete(key)
  }
}

beforeEach(() => {
  vi.stubGlobal('Storage', BrowserStorage)
  for (const name of ['localStorage', 'sessionStorage']) {
    vi.stubGlobal(name, new BrowserStorage())
  }
})
afterEach(() => {
  uninstallHostCopyForTests()
  vi.unstubAllGlobals()
})

const WORKSPACE = 'repo::/w'
const ID = toWebTerminalSurfaceTabId('tab')
const leaf = (leafId: string) => ({ type: 'leaf' as const, leafId })
const STALE_TAB: TerminalTab = {
  id: ID,
  ptyId: null,
  worktreeId: WORKSPACE,
  title: 'old name',
  customTitle: 'old name',
  color: '#111111',
  isPinned: false,
  sortOrder: 0,
  createdAt: 1
}
/** What an earlier page could have written: the tabs as they looked before the host's changed. */
const STALE = {
  activeRepoId: 'repo',
  activeWorktreeId: WORKSPACE,
  tabsByWorktree: { [WORKSPACE]: [STALE_TAB] },
  terminalLayoutsByTabId: {
    [ID]: { root: leaf('one'), activeLeafId: 'one', expandedLeafId: null }
  }
}

const split = {
  root: {
    type: 'split' as const,
    direction: 'vertical' as const,
    first: leaf('one'),
    second: leaf('two')
  },
  activeLeafId: 'two',
  expandedLeafId: null
}
const row = (leafId: string) => ({
  type: 'terminal',
  id: `tab::${leafId}`,
  parentTabId: 'tab',
  leafId,
  title: 'new name',
  customTitle: 'new name',
  color: '#222222',
  isPinned: true,
  isActive: leafId === 'two',
  status: 'ready',
  terminal: `term_${leafId}`,
  parentLayout: split
})
const HOST_BOOK = {
  worktree: WORKSPACE,
  tabs: [row('one'), row('two')]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the terminal fields the build reads.
} as unknown as RuntimeMobileSessionTabsResult

async function openPage(items: Record<string, string>) {
  const saved: { items: Record<string, string | null> }[] = []
  const call = (method: string, params?: unknown): Promise<unknown> => {
    if (method === 'preferences.load') {
      return Promise.resolve({ known: true, settings: {}, ui: {}, items })
    }
    saved.push(params as (typeof saved)[number])
    return Promise.resolve({ saved: true })
  }
  await installHostCopy(call as never, (error) => {
    throw error
  })
  const api = createWebWorkspaceSessionApi().session
  if (!api) {
    throw new Error('Expected the session API')
  }
  return { api, saved }
}

test('a window opened again draws its tabs from the host, whatever the page had written down', async () => {
  const { api } = await openPage({ [SESSION_STORAGE_KEY]: JSON.stringify(STALE) })
  const session = await api.get()
  expect(session.activeWorktreeId).toBe(WORKSPACE)
  expect([session.tabsByWorktree, session.terminalLayoutsByTabId]).toEqual([{}, {}])

  const known = new Map((session.tabsByWorktree[WORKSPACE] ?? []).map((tab) => [tab.id, tab]))
  const [drawn] = buildMirroredTerminalTabs(
    HOST_BOOK,
    'local',
    known,
    session.terminalLayoutsByTabId,
    {},
    0,
    1
  )
  expect(drawn.tab).toMatchObject({ customTitle: 'new name', color: '#222222', isPinned: true })
  expect(drawn.layout.root).toMatchObject({
    direction: 'vertical',
    first: leaf('one'),
    second: leaf('two')
  })
})

test('what the page sends of its session names the workspace and no tabs', async () => {
  const { api, saved } = await openPage({})
  const { tabsByWorktree, terminalLayoutsByTabId } = STALE
  await api.set({ ...(await api.get()), ...STALE } as WorkspaceSessionState)
  await api.patch({ tabsByWorktree, terminalLayoutsByTabId } as never)
  await flushHostCopy()
  const sent: WorkspaceSessionState = JSON.parse(saved.at(-1)?.items[SESSION_STORAGE_KEY] ?? 'null')
  expect(sent.activeWorktreeId).toBe(WORKSPACE)
  expect([sent.tabsByWorktree, sent.terminalLayoutsByTabId]).toEqual([{}, {}])
})
