// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { RepoUpdate } from '@/store/repos/repo-state'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { ComposerProjectSettings } from './ComposerProjectSettings'
import { useSaveThenCreate } from './use-save-then-create'

const shop: Repo = {
  id: 'shop',
  path: '/p/shop',
  displayName: 'shop',
  badgeColor: '',
  addedAt: 1,
  symlinkPaths: ['node_modules']
}
const stored = (): Repo => useAppStore.getState().repos[0]
/** What the project held at the moment the workspace was made. */
const created: Repo[] = []
let saves = true
const updateRepo = vi.fn(async (repoId: string, updates: RepoUpdate) => {
  await new Promise((resolve) => setTimeout(resolve, 5))
  if (saves) {
    useAppStore.setState((state) => ({
      repos: state.repos.map((repo) =>
        repo.id === repoId ? { ...repo, ...(updates as Partial<Repo>) } : repo
      )
    }))
  }
  return saves
})

beforeEach(() => {
  saves = true
  created.length = 0
  vi.stubGlobal('api', { fs: { readDir: async () => [{ name: '.env', isDirectory: false }] } })
  useAppStore.setState({ repos: [shop], updateRepo })
})
afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  updateRepo.mockClear()
})

const notCancelled = (): boolean => false
function Composer(): React.JSX.Element {
  const repo = useRepoMap().get('shop')
  const { projectSettingsRef, saveThenCreate } = useSaveThenCreate(async () => {
    if (repo) {
      created.push(repo)
    }
  }, notCancelled)
  return (
    <>
      {repo ? (
        <ComposerProjectSettings
          repo={repo}
          setupConfig={null}
          setupChecked
          handleRef={projectSettingsRef}
        />
      ) : null}
      <button type="button" onClick={() => void saveThenCreate()}>
        Create
      </button>
    </>
  )
}
const script = (): HTMLElement => screen.getByRole('textbox', { name: 'Setup script' })
const create = (): boolean => fireEvent.click(screen.getByRole('button', { name: 'Create' }))

it("shows the project's shared paths and adds one to the project itself", async () => {
  render(<Composer />)
  expect(screen.getByText('node_modules')).toBeTruthy()
  expect(
    screen.getByText("These are the project's settings. Worktrees you create later use them too.")
  ).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Add path' }))
  fireEvent.click(await screen.findByText('.env'))
  await waitFor(() => expect(stored().symlinkPaths).toEqual(['node_modules', '.env']))
  expect(updateRepo).toHaveBeenCalledWith(
    'shop',
    { symlinkPaths: ['node_modules', '.env'] },
    { hostId: 'local' }
  )
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Remove node_modules' })).toHaveProperty(
      'disabled',
      false
    )
  )
  fireEvent.click(screen.getByRole('button', { name: 'Remove node_modules' }))
  await waitFor(() => expect(stored().symlinkPaths).toEqual(['.env']))
})

it('saves the setup script to the project before the workspace is made with it', async () => {
  render(<Composer />)
  fireEvent.change(script(), { target: { value: 'pnpm install' } })
  create()
  expect(created).toEqual([])
  await waitFor(() => expect(created).toHaveLength(1))
  expect(created[0].hookSettings?.scripts.setup).toBe('pnpm install')
  // Nothing is being edited now: no second save.
  create()
  await waitFor(() => expect(created).toHaveLength(2))
  expect(updateRepo).toHaveBeenCalledTimes(1)
})

it('makes no workspace when the script could not be saved, and saves it again on the next try', async () => {
  const said = vi.spyOn(toast, 'error').mockReturnValue('id')
  saves = false
  render(<Composer />)
  fireEvent.change(script(), { target: { value: 'pnpm install' } })
  create()
  expect((await screen.findByRole('alert')).textContent).toBe('Could not save. Try again.')
  await waitFor(() => expect(said).toHaveBeenCalledWith('Could not save. Try again.'))
  expect(created).toEqual([])
  saves = true
  await act(async () => void create())
  await waitFor(() => expect(created).toHaveLength(1))
  expect(created[0].hookSettings?.scripts.setup).toBe('pnpm install')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says when the script written here would not run', () => {
  const hookSettings = {
    mode: 'auto' as const,
    commandSourcePolicy: 'shared-only' as const,
    scripts: { setup: 'pnpm install', archive: '' }
  }
  useAppStore.setState({ repos: [{ ...shop, hookSettings }] })
  render(<Composer />)
  expect(screen.getByText('Local scripts will not run')).toBeTruthy()
})
