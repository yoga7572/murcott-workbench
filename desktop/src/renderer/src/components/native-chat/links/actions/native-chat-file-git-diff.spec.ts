import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { openNativeChatFileGitDiff, readNativeChatFileGitChange } from './native-chat-file-git-diff'

const { getRuntimeGitStatus, activateAndRevealWorkspace, state } = vi.hoisted(() => ({
  getRuntimeGitStatus: vi.fn(),
  activateAndRevealWorkspace: vi.fn(),
  state: {
    activeWorktreeId: 'folder:1',
    activeView: 'terminal',
    openDiff: vi.fn(),
    openFile: vi.fn(),
    openConflictFile: vi.fn()
  }
}))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({ activateAndRevealWorkspace }))
vi.mock('@/runtime/source-control/git/runtime-git-status-client', () => ({ getRuntimeGitStatus }))
vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', () => ({
  getEditorFileReadContext: () => ({ target: { kind: 'environment', environmentId: 'here' } })
}))
vi.mock('../../../../store/index', () => ({ useAppStore: { getState: () => state } }))

const context = { worktreeId: 'folder:1', worktreePath: '/w', runtimeEnvironmentId: 'here' }
const entry = (path: string, area: GitStatusEntry['area']): GitStatusEntry => ({
  path,
  area,
  status: 'modified'
})
beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(state, { activeWorktreeId: 'folder:1', activeView: 'terminal' })
})

it('tells a folder without git from git failing', async () => {
  getRuntimeGitStatus.mockResolvedValueOnce({
    entries: [],
    readError: 'fatal: not a git repository (or any of the parent directories): .git'
  })
  expect(await readNativeChatFileGitChange('/w/a.ts', context)).toEqual({
    kind: 'not-a-repository'
  })
  getRuntimeGitStatus.mockResolvedValueOnce({ entries: [], readError: 'fatal: index file corrupt' })
  await expect(readNativeChatFileGitChange('/w/a.ts', context)).rejects.toThrow('corrupt')
})

it('finds the uncommitted change of that very file, what the file holds now before the staged side', async () => {
  const unstaged = entry('src/a.ts', 'unstaged')
  getRuntimeGitStatus.mockResolvedValue({
    entries: [entry('a.ts', 'unstaged'), entry('src/a.ts', 'staged'), unstaged]
  })
  expect(await readNativeChatFileGitChange('/w/src/a.ts', context)).toEqual({
    kind: 'changed',
    entry: unstaged
  })
  expect(await readNativeChatFileGitChange('/elsewhere/a.ts', context)).toEqual({
    kind: 'unchanged'
  })
  expect(await readNativeChatFileGitChange('/w/b.ts', context)).toEqual({ kind: 'unchanged' })
})

it('opens a new Markdown file as a diff too', () => {
  openNativeChatFileGitDiff(
    { kind: 'changed', entry: { path: 'n.md', area: 'untracked', status: 'untracked' } },
    context
  )
  expect(state.openFile).not.toHaveBeenCalled()
  expect(state.openDiff.mock.calls[0]?.slice(0, 5)).toEqual([
    'folder:1',
    '/w/n.md',
    'n.md',
    'markdown',
    false
  ])
})

it('says so when the folder belongs to a repository elsewhere', async () => {
  getRuntimeGitStatus.mockResolvedValueOnce({
    entries: [],
    readError: 'fatal: not a git repository (or any of the parent directories): .git',
    insideRepository: true
  })
  expect(await readNativeChatFileGitChange('/w/a.ts', context)).toEqual({
    kind: 'repository-elsewhere'
  })
  expect(getRuntimeGitStatus.mock.calls[0]?.[1]).toMatchObject({ includeOuterRepository: true })
})

describe('a chat whose workspace is not the one on screen', () => {
  const change = { kind: 'changed', entry: entry('a.ts', 'unstaged') } as const

  it.each([
    ['another workspace is', { activeWorktreeId: 'folder:2' }],
    ['the Activity page is', { activeView: 'activity' }]
  ])('shows the workspace before the diff opens in it: %s', (_what, shown) => {
    Object.assign(state, shown)
    openNativeChatFileGitDiff(change, context)
    expect(activateAndRevealWorkspace).toHaveBeenCalledWith('folder:1', {
      providesInitialSurface: true,
      executionHostId: 'runtime:here'
    })
    expect(state.openDiff).toHaveBeenCalledOnce()
    expect(activateAndRevealWorkspace.mock.invocationCallOrder[0]).toBeLessThan(
      state.openDiff.mock.invocationCallOrder[0]!
    )
  })

  it('opens nothing out of sight when the workspace cannot be shown', () => {
    state.activeWorktreeId = 'folder:2'
    activateAndRevealWorkspace.mockReturnValueOnce(false)
    openNativeChatFileGitDiff(change, context)
    expect(state.openDiff).not.toHaveBeenCalled()
  })

  it('leaves a workspace that is on screen alone', () => {
    openNativeChatFileGitDiff(change, context)
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
    expect(state.openDiff).toHaveBeenCalledOnce()
  })
})
