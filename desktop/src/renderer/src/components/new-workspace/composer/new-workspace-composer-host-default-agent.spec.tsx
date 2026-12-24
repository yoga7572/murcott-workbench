// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import type * as Transport from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../../../shared/murcott-profiles/constants'

type HostPreferences = Pick<AgentLaunchPreferences, 'defaultTuiAgent' | 'disabledTuiAgents'>

// A paired server's Default agent (Settings → Agents, that host) against this computer's default.
const host = vi.hoisted(() => {
  const preferences: HostPreferences = { defaultTuiAgent: undefined, disabledTuiAgents: undefined }
  return {
    preferences,
    inherited: false,
    offered: new Set<string>(),
    detected: new Set<string>(),
    submitQuick: vi.fn(async () => {}),
    mutateHostSettings: vi.fn(async () => ({})),
    updateSettings: vi.fn(async (_updates: Partial<GlobalSettings>) => {})
  }
})

vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: {
      state: 'settled',
      pickerContext: { executionHostId: 'runtime:server', pairingRevision: 2, runtimeId: 'rt' }
    },
    hostCapabilities: [],
    hostOnline: true,
    preferences: { agentLaunchChoices: {}, ...host.preferences },
    preferencesPending: false,
    preferencesInherited: host.inherited,
    contextKey: 'server',
    selectionFor: () => ({ ready: true })
  })
}))
vi.mock(
  '@/runtime/agent-launch-settings/agent-launch-settings-transport',
  async (importOriginal) => ({
    ...(await importOriginal<typeof Transport>()),
    mutateHostAgentLaunchSettings: host.mutateHostSettings
  })
)
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  useAgentsOfferedForLaunch: () => host.offered
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program', () => ({
  agentChoicePending: () => false
}))
vi.mock('@/hooks/useComposerState', () => ({
  useComposerState: () => ({
    cardProps: {
      detectedAgentIds: host.detected,
      agentRows: {
        target: { workspace: { kind: 'worktree', repoId: 'r', executionHostId: 'runtime:server' } }
      },
      projectOptions: [],
      selectedRepoIsGit: true,
      name: '',
      note: '',
      smartNameSelection: null
    },
    composerRef: { current: null },
    onComposerNodeChange: () => {},
    nameInputRef: { current: null },
    submitQuick: host.submitQuick,
    createDisabled: false,
    selectAddedProjectRepo: () => {},
    selectAddedProjectGroup: () => {}
  })
}))
vi.mock('@/components/new-workspace/composer/NewWorkspaceComposerCard', () => ({
  default: ({
    quickAgent,
    defaultTuiAgent,
    onSetDefaultAgent,
    onQuickAgentChange,
    onCreate
  }: {
    quickAgent: TuiAgent | null
    defaultTuiAgent: TuiAgent | 'blank' | null | undefined
    onSetDefaultAgent: (next: TuiAgent | 'blank') => void
    onQuickAgentChange: (agent: TuiAgent | null) => void
    onCreate: () => void
  }) => (
    <>
      <button
        type="button"
        data-quick-agent={quickAgent ?? ''}
        data-default-agent={defaultTuiAgent ?? ''}
        onClick={onCreate}
      >
        Create
      </button>
      <button type="button" onClick={() => onSetDefaultAgent(quickAgent ?? 'blank')}>
        Set as default
      </button>
      <button type="button" onClick={() => onQuickAgentChange('codex')}>
        Pick Codex
      </button>
      <button type="button" onClick={() => onQuickAgentChange(null)}>
        Pick no agent
      </button>
    </>
  )
}))
vi.mock('@/components/ui/dialog', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass
  }
})
vi.mock('../project-selection/use-composer-hosted-add-project', () => ({
  useComposerHostedAddProject: () => ({ addProjectOpen: false, nestedDialogCount: 0 })
}))

const { default: NewWorkspaceComposerModal } = await import('./NewWorkspaceComposerModal')

beforeEach(() => {
  host.inherited = false
  host.offered = new Set(['claude', 'codex'])
  host.detected = new Set(['claude', 'codex'])
  useAppStore.setState({
    activeModal: 'new-workspace-composer',
    modalData: {},
    settings: { ...getDefaultSettings('/home'), defaultTuiAgent: 'claude', disabledTuiAgents: [] },
    updateSettings: host.updateSettings
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.clearAllMocks()
})

async function createWith(preferences: HostPreferences): Promise<string | null> {
  host.preferences = preferences
  render(<NewWorkspaceComposerModal />)
  const create = screen.getByRole('button', { name: 'Create' })
  const shown = create.getAttribute('data-quick-agent')
  await act(async () => fireEvent.click(create))
  expect(host.submitQuick).toHaveBeenCalledWith(shown || null, expect.anything())
  return shown
}

it("preselects and launches the paired server's default agent, not this computer's", async () => {
  expect(await createWith({ defaultTuiAgent: 'codex', disabledTuiAgents: [] })).toBe('codex')
})

it("keeps this computer's default while the server's preferences are inherited", async () => {
  host.inherited = true
  expect(await createWith({ defaultTuiAgent: 'codex', disabledTuiAgents: [] })).toBe('claude')
})

it("falls back as before when the server's default is disabled or not installed there", async () => {
  expect(await createWith({ defaultTuiAgent: 'codex', disabledTuiAgents: ['codex'] })).toBe(
    'claude'
  )
  cleanup()
  host.offered = new Set(['claude'])
  host.detected = new Set(['claude'])
  expect(await createWith({ defaultTuiAgent: 'codex', disabledTuiAgents: [] })).toBe('claude')
})

it("marks the paired server's default and saves a new default to that server", async () => {
  host.preferences = { defaultTuiAgent: 'codex', disabledTuiAgents: [] }
  render(<NewWorkspaceComposerModal />)
  const create = screen.getByRole('button', { name: 'Create' })
  expect(create.getAttribute('data-quick-agent')).toBe('codex')
  expect(create.getAttribute('data-default-agent')).toBe('codex')
  fireEvent.click(screen.getByRole('button', { name: 'Set as default' }))
  expect(host.mutateHostSettings).toHaveBeenCalledWith(
    { environmentId: 'server', pairingRevision: 2, runtimeId: 'rt' },
    { type: 'default', agent: 'codex' }
  )
  expect(host.updateSettings).not.toHaveBeenCalled()
})

it("marks and saves this computer's default while the server's preferences are inherited", async () => {
  host.inherited = true
  host.preferences = { defaultTuiAgent: 'codex', disabledTuiAgents: [] }
  render(<NewWorkspaceComposerModal />)
  expect(screen.getByRole('button', { name: 'Create' }).getAttribute('data-default-agent')).toBe(
    'claude'
  )
  fireEvent.click(screen.getByRole('button', { name: 'Set as default' }))
  expect(host.updateSettings).toHaveBeenCalledWith({
    defaultTuiAgent: 'claude',
    newWorkspaceSetupOnly: false
  })
  expect(host.mutateHostSettings).not.toHaveBeenCalled()
})

it('asks to update a paired server too old to save its agent launch settings', async () => {
  const toastError = vi.spyOn(toast, 'error')
  host.mutateHostSettings.mockRejectedValueOnce(new Error('agent_launch_settings_unsupported'))
  host.preferences = { defaultTuiAgent: 'codex', disabledTuiAgents: [] }
  render(<NewWorkspaceComposerModal />)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Set as default' })))
  expect(toastError).toHaveBeenCalledWith('Update this server to edit its agent launch settings.')
  expect(host.updateSettings).not.toHaveBeenCalled()
  toastError.mockRestore()
})

/** Opens the dialog, does one thing in it and closes it, with the settings the last one left. */
async function pickLast(name: string): Promise<void> {
  render(<NewWorkspaceComposerModal />)
  await act(async () => fireEvent.click(screen.getByRole('button', { name })))
  cleanup()
  const [saved] = host.updateSettings.mock.calls.at(-1) ?? []
  useAppStore.setState((state) => ({
    settings: state.settings && { ...state.settings, ...saved }
  }))
  host.updateSettings.mockClear()
}
const preselected = (): string | null => {
  render(<NewWorkspaceComposerModal />)
  const shown = screen.getByRole('button', { name: 'Create' }).getAttribute('data-quick-agent')
  cleanup()
  return shown
}

it('preselects the agent picked last time, also when that was none', async () => {
  host.inherited = true
  expect(preselected()).toBe('claude')
  await pickLast('Pick Codex')
  expect(useAppStore.getState().settings?.newWorkspaceAgent).toEqual({
    agent: 'codex',
    over: 'claude'
  })
  expect(preselected()).toBe('codex')
  await pickLast('Pick no agent')
  expect(preselected()).toBe('')
})

it('goes by the default again once that is changed, or the agent picked last is gone', async () => {
  host.inherited = true
  await pickLast('Pick Codex')
  host.offered = new Set(['claude'])
  host.detected = new Set(['claude'])
  expect(preselected()).toBe('claude')
  host.offered = new Set(['claude', 'codex', 'gemini'])
  host.detected = new Set(['claude', 'codex', 'gemini'])
  expect(preselected()).toBe('codex')
  useAppStore.setState((state) => ({
    settings: state.settings && { ...state.settings, defaultTuiAgent: 'gemini' }
  }))
  expect(preselected()).toBe('gemini')
})
