// @vitest-environment happy-dom
// What this version cannot do is not offered. Each entry is looked for where it would be drawn, next to a
// neighbour that has to stay; taking its line out of shared/murcott/unbuilt-entries.ts brings it back.
import { cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { getSmartWorkspaceNameFieldCopy } from './new-workspace/name-field/smart-workspace-name-field-copy'
import { useSmartWorkspaceFieldAvailability } from './new-workspace/source-search/use-smart-workspace-field-availability'
import { BotSidebarNewMenu } from './bots/BotSidebarNewMenu'
import { BotSettingsRoot } from './bots/settings-view/BotSettingsRoot'
import { getDefaultRightSidebarActivityItems } from './right-sidebar/activity-bar/right-sidebar-default-activity-items'
import { ProjectSettingsHub } from './settings/repository/project/ProjectSettingsHub'
import { getRepositoryPaneSearchEntries } from './settings/repository/repository-search'
import { WorkspaceSleepMenuItems } from './sidebar/workspace-actions/sleep/WorkspaceSleepMenuItems'
import { StatusBarVisibilityMenu } from './status-bar/composition/StatusBarVisibilityMenu'
import { TerminalErrorToast } from './terminal-pane/errors/TerminalErrorToast'
import { canContinueAgentSessionInNewSession } from './terminal-pane/session-continuation/terminal-agent-session-continuation'

vi.mock('./bots/use-delete-bot', () => ({ useDeleteBot: () => async () => false }))

afterEach(cleanup)

// What a part is given only to pass on.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case hands over the fields the part reads.
const as = <T,>(value: unknown): T => value as T

it('offers no search in GitHub, GitLab, Linear or Jira for a new workspace, even when they look connected', () => {
  const refreshPreflightStatus = vi.fn(async () => {})
  const checkLinearConnection = vi.fn(async () => {})
  type Input = Parameters<typeof useSmartWorkspaceFieldAvailability>[0]
  const input = as<Input>({
    props: { branchesEnabled: true, typedTextEnabled: true, value: '' },
    state: { mode: 'smart', setMode: () => {}, setDebouncedQuery: () => {} },
    repoBackedSearchTargets: [{ gitlabSourceContext: { hostId: 'local' } }],
    preflightStatus: { glab: { installed: true } },
    preflightStatusChecked: false,
    preflightStatusContextKey: 'a',
    expectedPreflightContextKey: 'a',
    refreshPreflightStatus,
    linearStatus: { connected: true },
    linearStatusChecked: false,
    linearStatusPending: false,
    checkLinearConnection,
    jiraSourceConnected: true
  })
  const { result } = renderHook(() => useSmartWorkspaceFieldAvailability(input))
  expect(result.current.availableModes.map((mode) => mode.id)).toEqual([
    'smart',
    'branches',
    'text'
  ])
  expect(refreshPreflightStatus).not.toHaveBeenCalled()
  expect(checkLinearConnection).not.toHaveBeenCalled()
})

it('asks for a name or a branch, not for the address of an issue', () => {
  const copy = (branchesEnabled: boolean): string =>
    getSmartWorkspaceNameFieldCopy({
      repoBackedSourcesDisabled: false,
      linearAvailable: false,
      branchesEnabled,
      crossRepoSwitchTarget: 'project',
      disabled: false,
      mode: 'smart'
    }).placeholder
  expect(copy(true)).toBe('Type a name or a branch')
  expect(copy(false)).toBe('Type a workspace name')
})

it('has no side panel for earlier conversations, ports, checks or connectors', () => {
  const ids = getDefaultRightSidebarActivityItems({
    t: as((_key: string, text: string) => text),
    explorerShortcut: '',
    sourceControlShortcut: '',
    checksShortcut: '',
    portsShortcut: '',
    isBot: true
  }).map((item) => item.id)
  expect(ids).toEqual(expect.arrayContaining(['explorer', 'source-control', 'bot-activity']))
  for (const id of ['vault', 'ports', 'checks', 'pr-checks', 'bot-connectors']) {
    expect(ids).not.toContain(id)
  }
})

it('does not ask for an issue about a terminal that failed, and still says what happened', () => {
  render(
    <TooltipProvider>
      <TerminalErrorToast error="Something broke" paneOnClient={false} onDismiss={() => {}} />
    </TooltipProvider>
  )
  expect(screen.getByText(/Something broke/)).toBeTruthy()
  expect(screen.queryByText('file an issue')).toBeNull()
})

it('does not hand a conversation to another agent', () => {
  expect(canContinueAgentSessionInNewSession('claude')).toBe(false)
})

it('does not put a workspace to sleep', () => {
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger />
      <DropdownMenuContent>
        <WorkspaceSleepMenuItems
          isMultiContext={false}
          sleepLabel="Sleep"
          sleepDisabled={false}
          descendantCount={0}
          subtreeSleepDisabled
          onSleep={() => {}}
          onSleepSubtree={() => {}}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(screen.queryByText('Sleep')).toBeNull()
})

it('has no switch for ports or remote hosts in the menu of the status bar', () => {
  render(
    <StatusBarVisibilityMenu
      controller={as({
        detectedAgentIds: [],
        menuOpen: true,
        menuPoint: { x: 0, y: 0 },
        ownerUsage: {},
        recordFeatureInteraction: () => {},
        setMenuOpen: () => {},
        statusBarItems: [],
        toggleStatusBarItem: () => {}
      })}
    />
  )
  expect(screen.getByText('Resource Manager')).toBeTruthy()
  expect(screen.queryByText('Ports')).toBeNull()
  expect(screen.queryByText('Remote Hosts')).toBeNull()
})

it('makes a bot here only: none from a link or from another app', () => {
  render(
    <TooltipProvider>
      <BotSidebarNewMenu
        open
        onOpenChange={() => {}}
        canCreateGroup
        onNewBot={() => {}}
        onNewGroup={() => {}}
        onImport={() => {}}
      />
    </TooltipProvider>
  )
  expect(screen.getByText('Browse templates')).toBeTruthy()
  expect(screen.queryByText('From a link…')).toBeNull()
  expect(screen.queryByText('Import from another app…')).toBeNull()
})

it('has no schedule, access or sharing among the settings of a bot', () => {
  const bot = {
    id: 'b',
    hostId: 'local',
    name: 'Ada',
    agent: 'claude',
    folderWorkspaceId: 'f',
    notifications: {},
    members: [],
    paused: false
  }
  render(
    <TooltipProvider>
      <BotSettingsRoot
        bot={as(bot)}
        home={null}
        update={async () => null}
        open={() => {}}
        onDeleted={() => {}}
      />
    </TooltipProvider>
  )
  expect(screen.getByText('Permissions')).toBeTruthy()
  for (const text of [
    'Schedule',
    'Look around',
    'Memory upkeep',
    'Access',
    'Connectors',
    'Tools'
  ]) {
    expect(screen.queryByText(text)).toBeNull()
  }
  expect(screen.queryByRole('button', { name: 'Share' })).toBeNull()
})

it('has no page for MCP servers, a browser or GitHub in the settings of a project, nor a search for them', () => {
  const repo = { id: 'r', path: '/p', displayName: 'p', badgeColor: '', addedAt: 0, kind: 'git' }
  render(
    <TooltipProvider>
      <ProjectSettingsHub
        repo={as(repo)}
        project={null}
        yamlHooks={null}
        hooksSupported
        isLocalWindowsProject={false}
        onOpenSubpage={() => {}}
        removeSection={null}
      />
    </TooltipProvider>
  )
  for (const text of ['General', 'Hooks & cleanup', 'Worktrees & files', 'Agent folder trust']) {
    expect(screen.getByText(text)).toBeTruthy()
  }
  expect(screen.queryByText(/MCP servers$|browser|GitHub|Jira/)).toBeNull()
  const pages = getRepositoryPaneSearchEntries(as(repo)).map((entry) => entry.projectSubPage)
  expect(pages).toContain('agents')
  expect(pages).not.toContain('mcp')
  expect(pages).not.toContain('source-control')
})
