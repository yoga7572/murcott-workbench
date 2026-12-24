// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor
} from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { RepoUpdate } from '@/store/repos/repo-state'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useComposerState } from '@/hooks/useComposerState'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import type { WorktreeCreationRequest } from '@/lib/workspace/creation/pending-worktree-creation'
import { getDefaultSettings } from '../../../../../shared/murcott-profiles/constants'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type {
  RepoHookSettings,
  SetupRunPolicy
} from '../../../../../shared/workspace-setup/murcott-yaml-hook-types'

/** Each workspace asked for, with the setup script its project held at that moment. */
const made = vi.hoisted((): { request: WorktreeCreationRequest; script?: string }[] => [])
vi.mock('@/lib/workspace/creation/worktree-creation-flow', () => ({
  preloadWorktreeCreationExecute: () => {},
  runBackgroundWorktreeCreation: (request: WorktreeCreationRequest) =>
    made.push({ request, script: stored(request.repoId)?.hookSettings?.scripts.setup })
}))
// The source search asks Git hosts for work items, which is not what these are about.
vi.mock('@/components/new-workspace/SmartWorkspaceNameField', () => ({ default: () => null }))
const { default: NewWorkspaceComposerModal } = await import('./NewWorkspaceComposerModal')

const LOCAL = 'refs/heads/main'
const hooks = (setup: string, setupRunPolicy?: SetupRunPolicy): RepoHookSettings => ({
  mode: 'auto',
  setupRunPolicy,
  scripts: { setup, archive: '' }
})
const project = (id: string, hookSettings: RepoHookSettings): Repo => ({
  id,
  path: `/p/${id}`,
  displayName: id,
  badgeColor: '',
  addedAt: 1,
  kind: 'git',
  symlinkPaths: ['node_modules'],
  hookSettings
})
const stored = (id = 'shop'): Repo | undefined =>
  useAppStore.getState().repos.find((repo) => repo.id === id)
const updateRepo = async (repoId: string, updates: RepoUpdate): Promise<boolean> => {
  await new Promise((resolve) => setTimeout(resolve, 5))
  useAppStore.setState((state) => ({
    repos: state.repos.map((repo) =>
      repo.id === repoId ? { ...repo, ...(updates as Partial<Repo>) } : repo
    )
  }))
  return true
}
/** Answers nothing to whatever the dialog asks beside these, and never calls back. */
const quiet = (known: Record<string, unknown> = {}): unknown =>
  new Proxy(known, {
    get: (target, key) =>
      target[String(key)] ?? (/^on[A-Z]/.test(String(key)) ? () => () => {} : async () => undefined)
  })

function open(hookSettings: RepoHookSettings): void {
  useAppStore.setState({ repos: [project('shop', hookSettings)] })
  render(
    <TooltipProvider>
      <NewWorkspaceComposerModal />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: /Advanced/ }))
}

/** What the host answers about murcott.yaml. */
let murcottYaml: Record<string, unknown>

beforeEach(() => {
  murcottYaml = { hasHooks: false, hooks: null }
  made.length = 0
  const groups: Record<string, unknown> = {
    hooks: quiet({ check: async () => murcottYaml }),
    platform: { get: () => ({ platform: 'darwin' }) },
    settings: quiet({ get: async () => getDefaultSettings('/home') }),
    fs: quiet({ readDir: async () => [] }),
    sparsePresets: quiet({ list: async () => [] }),
    repos: quiet({
      getBaseRefDefault: async ({ startFrom }: { startFrom?: string }) => ({
        defaultBaseRef: 'origin/main',
        remoteCount: 1,
        ...(startFrom === LOCAL
          ? {}
          : { unpushed: { base: 'origin/main', branch: 'main', ref: LOCAL, count: 1 } })
      })
    })
  }
  vi.stubGlobal(
    'api',
    new Proxy(groups, { get: (target, key) => (target[String(key)] ??= quiet()) })
  )
  useAppStore.setState({
    activeModal: 'new-workspace-composer',
    modalData: { initialRepoId: 'shop', prefilledName: 'fix' },
    settings: getDefaultSettings('/home'),
    prefetchWorkItems: () => {},
    updateRepo
  })
})
afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

const runSetup = (): Promise<HTMLElement> => screen.findByRole('switch', { name: 'Run setup' })
const write = (setup: string): void => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Setup script' }), {
    target: { value: setup }
  })
}
const create = (): boolean =>
  fireEvent.click(screen.getByRole('button', { name: 'Create worktree' }))
const theOneMade = async (): Promise<(typeof made)[number]> => {
  await waitFor(() => expect(made).toHaveLength(1))
  return made[0]
}

it("leaves Run setup off when the project's settings are changed after it", async () => {
  open(hooks('pnpm install'))
  fireEvent.click(await runSetup())
  expect((await runSetup()).getAttribute('aria-checked')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: 'Remove node_modules' }))
  await waitFor(() => expect(stored()?.symlinkPaths).toEqual([]))
  expect((await runSetup()).getAttribute('aria-checked')).toBe('false')
  create()
  expect((await theOneMade()).request.setupDecision).toBe('skip')
})

it('leaves Run setup off when the press that makes the workspace saves a new script first', async () => {
  open(hooks('pnpm install'))
  fireEvent.click(await runSetup())
  write('pnpm ci')
  create()
  const { request, script } = await theOneMade()
  expect(script).toBe('pnpm ci')
  expect(request.setupDecision).toBe('skip')
})

it('keeps the answer of a project that asks each time', async () => {
  open(hooks('pnpm install', 'ask'))
  fireEvent.click(await screen.findByRole('button', { name: /Skip/ }))
  write('pnpm ci')
  create()
  expect((await theOneMade()).request.setupDecision).toBe('skip')
})

/** The dialog's own state, with two projects that both have a script. */
function twoProjects(): { current: ReturnType<typeof useComposerState>['cardProps'] } {
  useAppStore.setState({
    repos: [project('shop', hooks('pnpm install')), project('site', hooks('make'))]
  })
  const { result } = renderHook(
    () => useComposerState({ persistDraft: false, initialRepoId: 'shop' }).cardProps
  )
  return result
}

it('goes by the default again for another project, and once the project has another default', async () => {
  const card = twoProjects()
  await waitFor(() => expect(card.current.setupDecision).toBe('run'))
  act(() => card.current.onSetupDecisionChange('skip'))
  act(() => card.current.onRepoChange('site'))
  await waitFor(() => expect(card.current.setupDecision).toBe('run'))
  expect(card.current.repoId).toBe('site')
  await act(() => updateRepo('site', { hookSettings: hooks('make', 'skip-by-default') }))
  expect(card.current.setupDecision).toBe('skip')
})

it('does not take a choice along to another project while murcott.yaml cannot be read', async () => {
  murcottYaml = { hasHooks: false, hooks: null, unavailable: true }
  const card = twoProjects()
  await act(async () => {})
  act(() => card.current.onSetupDecisionChange('skip'))
  expect(card.current.setupDecision).toBe('skip')
  act(() => card.current.onRepoChange('site'))
  expect(card.current.repoId).toBe('site')
  expect(card.current.setupDecision).toBeNull()
})

it.each([
  ['the button', create],
  [
    'the shortcut, typed in the script itself',
    () =>
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Setup script' }), {
        key: 'Enter',
        [getShortcutPlatform() === 'darwin' ? 'metaKey' : 'ctrlKey']: true
      })
  ]
])(
  'saves the script still being written before the workspace is made with %s',
  async (_, press) => {
    open(hooks('pnpm install'))
    await runSetup()
    write('pnpm ci')
    press()
    const { request, script } = await theOneMade()
    expect(script).toBe('pnpm ci')
    expect(request.setupDecision).toBe('run')
  }
)

it('makes the workspace from the local branch after the one press that asks for it', async () => {
  open(hooks('pnpm install'))
  fireEvent.click(await screen.findByRole('button', { name: 'Start from local main instead' }))
  create()
  expect((await theOneMade()).request.baseBranch).toBe(LOCAL)
})
