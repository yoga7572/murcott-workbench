// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeAtRiskLocalFiles } from '../../../../../../shared/worktree/removal/at-risk-local-files'
import DeleteWorktreeDialog from './DeleteWorktreeDialog'
import { runWorktreeDeletesInParallel } from './worktree-delete-execution'
import { toWorktreeDeleteIdentities } from './worktree-delete-request'

vi.mock('./worktree-delete-execution', () => ({
  runWorktreeDeletesInParallel: vi.fn(async () => [])
}))

const repo: Repo = { id: 'shop', path: '/p/shop', displayName: 'shop', badgeColor: '', addedAt: 1 }
const makeWorktree = (name: string): Worktree => ({
  id: `shop::/w/${name}`,
  repoId: repo.id,
  path: `/w/${name}`,
  displayName: name,
  branch: name,
  head: 'abc',
  isBare: false,
  isMainWorktree: false,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1
})
const clean: WorktreeAtRiskLocalFiles = { count: 0, samplePaths: [], paths: [], complete: true }

const answers = new Map<string, WorktreeAtRiskLocalFiles | Error>()
beforeEach(() => {
  answers.clear()
  vi.stubGlobal('api', {
    git: {
      status: async () => ({ entries: [], conflictOperation: 'unknown' }),
      atRiskLocalFiles: async ({ worktreePath }: { worktreePath: string }) => {
        const answer = answers.get(worktreePath) ?? clean
        if (answer instanceof Error) {
          throw answer
        }
        return answer
      }
    }
  })
})
afterEach(() => {
  cleanup()
  vi.mocked(runWorktreeDeletesInParallel).mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

function open(...names: string[]): void {
  const worktrees = names.map(makeWorktree)
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: worktrees },
    gitStatusByWorktree: Object.fromEntries(worktrees.map((item) => [item.id, []])),
    activeModal: 'delete-worktree',
    modalData: {
      worktreeDeleteIdentities: toWorktreeDeleteIdentities(worktrees),
      ...(names.length > 1
        ? { worktreeIds: worktrees.map((item) => item.id) }
        : { worktreeId: worktrees[0].id })
    }
  })
  render(<DeleteWorktreeDialog />)
}
const commits = (count: number) =>
  Array.from({ length: count }, (_, n) => ({ id: `abc000${n}`, subject: `change ${n}` }))

it('keeps Git checks for files written after an ordinary deletion preview', async () => {
  open('login')
  const button = await screen.findByRole('button', { name: 'Delete' })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button)
  await waitFor(() => expect(runWorktreeDeletesInParallel).toHaveBeenCalledTimes(1))
  expect(vi.mocked(runWorktreeDeletesInParallel).mock.calls[0][1]?.force).toBe(false)
})

it('lists the commits that were never pushed, by short id and subject, and counts the rest', async () => {
  answers.set('/w/login', { ...clean, unpushed: { count: 12, branch: true, commits: commits(10) } })
  open('login')
  const list = await screen.findByRole('list', { name: 'Commits not pushed yet' })
  const rows = within(list).getAllByRole('listitem')
  expect(rows).toHaveLength(10)
  expect(rows[0].textContent).toBe('abc0000change 0')
  expect(screen.getByText('2 more')).toBeTruthy()
})

it('counts nothing more when every unpushed commit is listed', async () => {
  answers.set('/w/login', { ...clean, unpushed: { count: 1, branch: true, commits: commits(1) } })
  open('login')
  await screen.findByRole('list', { name: 'Commits not pushed yet' })
  expect(screen.queryByText(/more$/)).toBeNull()
})

it('names what still runs there and says that deleting ends it first', async () => {
  answers.set('/w/login', { ...clean, running: { names: ['claude', 'node'], complete: true } })
  open('login')
  expect(
    await screen.findByText('Still running here: claude and node. Deleting ends them first.')
  ).toBeTruthy()
})

it('says so when it cannot tell what runs, also when the check itself failed', async () => {
  answers.set('/w/login', { ...clean, running: { names: ['node'], complete: false } })
  answers.set('/w/other', new Error('the host went away'))
  open('login', 'other')
  await screen.findByText(/^Still running here: node\..*Some of its terminals could not be checked/)
  expect(await screen.findByText(/^Couldn't tell whether anything is still running/)).toBeTruthy()
})

it('says it per workspace when several are deleted, and nothing for one that loses nothing', async () => {
  answers.set('/w/login', { ...clean, unpushed: { count: 1, branch: true, commits: commits(1) } })
  answers.set('/w/other', { ...clean, running: { names: ['vim'], complete: true } })
  open('login', 'other', 'third')
  const login = await screen.findByRole('region', { name: 'login' })
  expect(within(login).getByText('change 0')).toBeTruthy()
  const other = await screen.findByRole('region', { name: 'other' })
  expect(within(other).getByText(/^Still running here: vim/)).toBeTruthy()
  await waitFor(() => expect(screen.queryByRole('region', { name: 'third' })).toBeNull())
})
