// @vitest-environment happy-dom
// What this version cannot do is not offered. Each entry is looked for where it would be drawn, next to a
// neighbour that has to stay; taking its line out of shared/murcott/unbuilt-entries.ts brings it back.
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { Dialog } from '@/components/ui/dialog'
import { AddRepoDialogStepContent } from './sidebar/project-admission/dialog/AddRepoDialogStepContent'
import { THIS_COMPUTER_ENVIRONMENT_ID } from '@/lib/files/os-open/this-computer-host'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { getSmartWorkspaceNameFieldCopy } from './new-workspace/name-field/smart-workspace-name-field-copy'
import { useSmartWorkspaceFieldAvailability } from './new-workspace/source-search/use-smart-workspace-field-availability'
import { BotSidebarNewMenu } from './bots/BotSidebarNewMenu'
import { BotMemoryPanel } from './settings/bots/BotMemoryPanel'
import { AppearanceWindowSidebarSection } from './settings/appearance/AppearanceWindowSidebarSection'
import { getAppearancePaneSearchEntries } from './settings/appearance/appearance-search'
import { GeneralConfirmationsSection } from './settings/general/GeneralConfirmationsSection'
import { getGeneralPaneSearchEntries } from './settings/general/general-search'
import { buildShortcutDefinitionCatalog } from './settings/shortcuts/shortcut-definition-catalog'
import { getShortcutsPaneSearchEntries } from './settings/shortcuts/shortcuts-search'
import { getRepositoryGitHooksSearchEntries } from './settings/repository/hooks/repository-git-hooks-search-entries'
import { WorktreeLineageSubMenu } from './sidebar/workspace-actions/context-menu/WorktreeContextMenuSubMenus'
import { WorktreeCardLinkedItemsSection } from './sidebar/workspace-card/review/WorktreeCardLinkedItemsSection'
import { WorktreeCardDisplayTiles } from './sidebar/workspace-card/template/WorktreeCardDisplayTiles'
import { createPluginsSettingsShortcutHandler } from '@/lib/app-commands/plugin-settings-shortcut-handler'
import { buildBotScopeEntries } from './worktree-jump/worktree-jump-palette-bot-scope-entries'
import { BotItemQuickReplyRows } from './bots/items/BotItemQuickReplyRows'
import { NativeChatComposerActions } from './native-chat/composer/controls/NativeChatComposerActions'
import { buildSettingsNavigationMetadata } from './settings/navigation/build-settings-navigation-metadata'
import {
  buildSettingsSearchResults,
  rankSettingsSearchResults
} from './settings/navigation/settings-search-results'
import { selectAppRootSurfaceVoiceEnabled } from '@/app-shell/root-surfaces/app-root-surface-settings'
import { i18n } from '@/i18n/i18n'
import { getDefaultSettings } from '../../../shared/murcott-profiles/constants'
import { BotSettingsRoot } from './bots/settings-view/BotSettingsRoot'
import { getDefaultRightSidebarActivityItems } from './right-sidebar/activity-bar/right-sidebar-default-activity-items'
import { ProjectSettingsHub } from './settings/repository/project/ProjectSettingsHub'
import { getRepositoryPaneSearchEntries } from './settings/repository/repository-search'
import { WorkspaceSleepMenuItems } from './sidebar/workspace-actions/sleep/WorkspaceSleepMenuItems'
import { StatusBarVisibilityMenu } from './status-bar/composition/StatusBarVisibilityMenu'
import { RepoHeaderWindowMenuItems } from './sidebar/worktree-list/rows/RepoHeaderWindowMenuItems'
import { getWorktreeLineageDropTargetIdentity } from './sidebar/worktree-list/drag/worktree-lineage-drag-drop'
import { WorktreeCardDisplayMenuItem } from './sidebar/workspace-card/surface/worktree-card-display-menu'
import { SidebarGroupByToggle } from './sidebar/worktree-list/controls/SidebarGroupByToggle'
import { WorktreeCardPropertiesMenuItem } from './sidebar/workspace-card/surface/worktree-card-option-items'
import { getResourceManagerAriaLabel } from './status-bar/resources/popover/resource-manager-terminal-copy'
import { writeWebKeybindingAction } from '@/web/preload-api/keybindings/web-keybindings-api'
import { WorkspaceOptionsMenuItems } from './sidebar/worktree-list/controls/workspace-options-menu-items'
import SidebarFilter from './sidebar/worktree-list/controls/SidebarFilter'
import { ActivityScopeFilterMenuItems } from './activity/thread-list/activity-scope-filter-controls'
import { WorktreeCardStyleSetting } from './settings/appearance/WorktreeCardStyleSetting'
import { getWorktreeCardStyleEntry } from './settings/appearance/appearance-worktree-card-style-search'
import { selectDrawnWorktreeCardStyle } from '@/store/appearance/worktree-card-style'
import { useAppStore } from '@/store'
import zhHant from '@/i18n/locales/zh-Hant.json'
import zh from '@/i18n/locales/zh.json'
import { TerminalErrorToast } from './terminal-pane/errors/TerminalErrorToast'
import { canContinueAgentSessionInNewSession } from './terminal-pane/session-continuation/terminal-agent-session-continuation'

vi.mock('./bots/use-delete-bot', () => ({ useDeleteBot: () => async () => false }))

afterEach(cleanup)

// What a part is given only to pass on.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case hands over the fields the part reads.
const as = <T,>(value: unknown): T => value as T

it('shows SSH guidance only for another server, even when this Mac has a runtime id', () => {
  const onBrowse = vi.fn()
  const start = (activeRuntimeEnvironmentId: string) => (
    <Dialog open>
      <AddRepoDialogStepContent
        {...as<Parameters<typeof AddRepoDialogStepContent>[0]>({
          step: 'add',
          isRuntimeEnvironmentActive: true,
          activeRuntimeEnvironmentId,
          browseHostKind: 'runtime',
          repoCount: 0,
          isAdding: false,
          nestedScanInProgress: false,
          onBrowse
        })}
      />
    </Dialog>
  )
  const view = render(start('paired-server'))
  expect(screen.getByText(/Project on this server's SSH host/)).toBeTruthy()
  view.rerender(start(THIS_COMPUTER_ENVIRONMENT_ID))
  expect(screen.queryByText(/SSH host|another server/)).toBeNull()
  expect(screen.getByText(/Local project, Git repo/)).toBeTruthy()
  fireEvent.click(screen.getByText('Browse folder'))
  expect(onBrowse).toHaveBeenCalledTimes(1)
  view.rerender(start('paired-server'))
  expect(screen.getByText(/Project on this server's SSH host/)).toBeTruthy()
})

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
  for (const id of ['ports', 'checks', 'pr-checks', 'bot-connectors']) {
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

it('makes a bot here only: none from a template, a link or another app', () => {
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
  expect(screen.getByText('New bot')).toBeTruthy()
  expect(screen.queryByText('Browse templates')).toBeNull()
  expect(screen.queryByRole('separator')).toBeNull()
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
  expect(screen.getByText('Computer')).toBeTruthy()
  for (const text of [
    'Permissions',
    'Schedule',
    'Look around',
    'Memory upkeep',
    'Mark items stale after',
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

const titles = (entries: readonly { title: string }[]): string[] =>
  entries.map((entry) => entry.title)

it('has no switch for a button of a page that is not there, on the page or in the search', () => {
  render(
    <TooltipProvider>
      <AppearanceWindowSidebarSection
        settings={as({})}
        updateSettings={() => {}}
        tilingWindowModeEntry={undefined}
        worktreeCardStyleEntry={undefined}
        workspaceCardLayoutEntry={undefined}
      />
    </TooltipProvider>
  )
  const advanced = screen.queryByRole('button', { name: /Advanced/ })
  if (advanced?.getAttribute('aria-expanded') === 'false') {
    fireEvent.click(advanced)
  }
  const found = titles(getAppearancePaneSearchEntries())
  expect(screen.getAllByText('Keep pinned worktrees in their lists').length).toBeGreaterThan(0)
  expect(found).toContain('Keep pinned worktrees in their lists')
  for (const text of [
    'Show Automations button',
    'Show Murcott Mobile button',
    'Ports',
    'Usage percentages'
  ]) {
    expect(screen.queryByText(text)).toBeNull()
    expect(found).not.toContain(text)
  }
})

it('asks before a deletion only where there is something to delete', () => {
  render(<GeneralConfirmationsSection settings={as({})} updateSettings={() => {}} />)
  const found = titles(getGeneralPaneSearchEntries())
  expect(screen.getByText('Deleting a workspace')).toBeTruthy()
  expect(found).toContain('Deleting a workspace')
  for (const text of ['Deleting an automation', 'Deleting an artifact', 'Removing a phone']) {
    expect(screen.queryByText(text)).toBeNull()
    expect(found).not.toContain(text)
  }
})

it('does not find what the General page does not show', () => {
  const found = titles(getGeneralPaneSearchEntries())
  for (const text of [
    'Star Murcott on GitHub',
    'Murcott skill for agents',
    'murcott in other terminals',
    'Updates'
  ]) {
    expect(found).not.toContain(text)
  }
})

it('lists no shortcut to a page or a panel that is not there', () => {
  const { definitions } = buildShortcutDefinitionCatalog({
    disabledTuiAgents: [],
    pluginCommands: [],
    keybindings: {},
    platform: 'darwin',
    missionControlConflictMessage: '',
    floatingWorkspaceShortcutsActive: false
  })
  const ids = definitions.map((definition) => definition.id)
  expect(ids).toEqual(expect.arrayContaining(['sidebar.explorer.toggle', 'workspace.create']))
  for (const id of [
    'view.plugins',
    'sidebar.checks.toggle',
    'sidebar.ports.toggle',
    'sidebar.childWorkspaces.toggle',
    'voice.dictation',
    'tab.newBrowser',
    'browser.reload',
    'browser.find',
    'botItem.back',
    'botItem.next'
  ]) {
    expect(ids).not.toContain(id)
  }
  // The keys do nothing either, so they stay free for what has the focus.
  const open = vi.fn(() => true)
  expect(createPluginsSettingsShortcutHandler(null, open)()).toBe(false)
  expect(open).not.toHaveBeenCalled()
  const found = titles(getShortcutsPaneSearchEntries())
  expect(found).toContain('Toggle right sidebar')
  expect(found).not.toContain('Open plugins')
  expect(found).not.toContain('Reload Browser Page')
  expect(found).not.toContain('Next item')
  // Nor does a hidden one keep its keys from another action.
  const kept = writeWebKeybindingAction('sidebar.explorer.toggle', ['Mod+Alt+ArrowDown'])
  expect(kept.overrides['sidebar.explorer.toggle']).toEqual(['Mod+Alt+ArrowDown'])
})

it('shows what a bot remembers without a history that nobody keeps', () => {
  render(
    <TooltipProvider>
      <BotMemoryPanel
        bot={as({ id: 'b', hostId: 'local' })}
        file={{ disk: '- Likes tea', refresh: async () => {} }}
        defaultTab="history"
        onOpenAsFile={() => {}}
      />
    </TooltipProvider>
  )
  expect(screen.getByText('Likes tea')).toBeTruthy()
  expect(screen.queryByText('History')).toBeNull()
  // The host has no method for one line of it; the file itself still opens.
  expect(screen.queryByLabelText('Add memory')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Forget' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Likes tea' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Open as file' })).toBeTruthy()
})

it('leads to no templates from the search for bots', () => {
  const { entries, note } = buildBotScopeEntries({
    visibleExtraSections: [],
    botCatalogSize: 0,
    query: '',
    t: as((_key: string, text: string) => text),
    handleExpandSection: () => {}
  })
  expect(entries).toEqual([])
  expect(note).toBe('No bots yet')
})

it('does not put a workspace under another one', () => {
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger />
      <DropdownMenuContent>
        <WorktreeLineageSubMenu
          model={as({
            canCreateChildWorktree: true,
            eligibleParentCount: 1,
            repo: { kind: 'git' }
          })}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(screen.queryByText('Parent & Children')).toBeNull()
})

it('offers no link to a review or a task, and still shows one kept from before', () => {
  const section = (linkedItems: unknown[], showItems: boolean): React.JSX.Element => (
    <TooltipProvider>
      <WorktreeCardLinkedItemsSection
        workspace={as({ id: 'w', linkedItems })}
        review={null}
        showItems={showItems}
        onManage={() => {}}
      />
    </TooltipProvider>
  )
  const { rerender } = render(section([], false))
  expect(screen.queryByText('Linked work')).toBeNull()
  rerender(section([{ provider: 'github', type: 'issue', number: 12 }], true))
  expect(screen.getAllByText(/#12/).length).toBeGreaterThan(0)
})

it('has no command for GitHub issues in the search of a project', () => {
  const found = titles(getRepositoryGitHooksSearchEntries({ kind: 'git', displayName: 'p' }))
  expect(found).toContain('Setup script')
  expect(found).not.toContain('Custom GitHub issue command')
})

it('does not offer to draw ports, issues or reviews on a card', () => {
  render(<WorktreeCardDisplayTiles identityScope="branch" />)
  expect(screen.getByText('Notes')).toBeTruthy()
  for (const text of ['Ports', 'PR / MR', 'Issues']) {
    expect(screen.queryByText(text)).toBeNull()
  }
})

it('has no row for issues or reviews in the menus of what a card shows', () => {
  const menu = (items: React.JSX.Element): void => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger />
        <DropdownMenuContent>{items}</DropdownMenuContent>
      </DropdownMenu>
    )
  }
  const openSub = (name: RegExp): void => {
    const trigger = screen.getByRole('menuitem', { name })
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowRight' })
  }
  menu(<WorktreeCardPropertiesMenuItem preserveWorkspaceBoardOpen={false} />)
  openSub(/Show properties/)
  expect(screen.getByRole('menuitemcheckbox', { name: 'Notes' })).toBeTruthy()
  for (const name of ['GitHub ticket', 'Linear issue', 'Jira issue', 'PR/MR link', 'Ports']) {
    expect(screen.queryByRole('menuitemcheckbox', { name })).toBeNull()
  }
  cleanup()
  menu(<WorktreeCardDisplayMenuItem preserveWorkspaceBoardOpen={false} />)
  openSub(/Card display/)
  expect(screen.getByRole('menuitemcheckbox', { name: 'Notes' })).toBeTruthy()
  expect(screen.queryByRole('menuitemcheckbox', { name: 'Issues' })).toBeNull()
  openSub(/More/)
  expect(screen.getByText('Details')).toBeTruthy()
  expect(screen.queryByText('Trackers')).toBeNull()
})

it('groups by no state of a pull request, and has no row for automations on a card', () => {
  render(<SidebarGroupByToggle groupBy="repo" setGroupBy={() => {}} />)
  expect(screen.getAllByRole('radio').map((item) => item.textContent)).toEqual([
    'None',
    'Status',
    'Project'
  ])
  cleanup()
  for (const [Item, sub] of [
    [WorktreeCardPropertiesMenuItem, [/Show properties/]],
    [WorktreeCardDisplayMenuItem, [/Card display/, /More/]]
  ] as const) {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger />
        <DropdownMenuContent>
          <Item preserveWorkspaceBoardOpen={false} />
        </DropdownMenuContent>
      </DropdownMenu>
    )
    for (const name of sub) {
      const trigger = screen.getByRole('menuitem', { name })
      trigger.focus()
      fireEvent.keyDown(trigger, { key: 'ArrowRight' })
    }
    expect(screen.getByRole('menuitemcheckbox', { name: 'Host' })).toBeTruthy()
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Automation' })).toBeNull()
    cleanup()
  }
})

it('has no filter for workspaces made by automations, in the options or in the search', () => {
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger />
      <DropdownMenuContent>
        <WorkspaceOptionsMenuItems showClearProjectFilter={false} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  expect(screen.getByText('Hide CLI-created')).toBeTruthy()
  expect(screen.queryByText('Hide automation-created')).toBeNull()
  cleanup()
  render(
    <TooltipProvider>
      <SidebarFilter />
    </TooltipProvider>
  )
  fireEvent.click(screen.getAllByRole('button')[0]!)
  fireEvent.keyDown(screen.getAllByRole('button')[0]!, { key: 'Enter' })
  expect(screen.getByText('Hide CLI-created')).toBeTruthy()
  expect(screen.queryByText('Hide automation-created')).toBeNull()
  cleanup()
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger />
      <DropdownMenuContent>
        <ActivityScopeFilterMenuItems />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  expect(screen.getByText('Hide CLI-created')).toBeTruthy()
  expect(screen.queryByText('Hide automation-created')).toBeNull()
  expect(JSON.stringify(getAppearancePaneSearchEntries())).not.toMatch(/automation-created/i)
})

it('offers no card that puts the pull request first; whoever had picked it gets the usual one', () => {
  const picked = {
    worktreeCardStyleInSettings: true,
    experimentalNewWorktreeCardStyle: true,
    experimentalWorktreeCardV2: false
  }
  const entry = getWorktreeCardStyleEntry()
  render(
    <TooltipProvider>
      <WorktreeCardStyleSetting
        entry={entry}
        settings={as(picked)}
        updateSettings={() => {}}
        forceVisible
      />
    </TooltipProvider>
  )
  expect(screen.getAllByRole('radio').map((item) => item.textContent)).toEqual([
    'Classic',
    'Minimal'
  ])
  expect(screen.getByRole('radio', { name: 'Minimal' }).getAttribute('aria-checked')).toBe('true')
  expect(entry.keywords).toContain('Minimal')
  expect(entry.keywords).not.toContain('PR focused')
  cleanup()
  useAppStore.setState({ settings: as(picked) })
  onTestFinished(() => useAppStore.setState({ settings: null }))
  expect(selectDrawnWorktreeCardStyle(useAppStore.getState())).toBe('v2')
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger />
      <DropdownMenuContent>
        <WorkspaceOptionsMenuItems showClearProjectFilter={false} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const trigger = screen.getByRole('menuitem', { name: /Card style/ })
  expect(trigger.textContent).toContain('Minimal')
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowRight' })
  expect(screen.getByRole('menuitemradio', { name: 'Classic' })).toBeTruthy()
  expect(screen.queryByRole('menuitemradio', { name: 'PR focused' })).toBeNull()
})

it('opens no project in a second window', () => {
  const entry = {
    hostId: 'local',
    repoId: 'r',
    claim: { kind: 'project', hostId: 'local', repoId: 'r' },
    resolved: { currentOwnerWindowKey: 'main', canOpenInNewWindow: true, destinations: [] }
  }
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger />
      <DropdownMenuContent>
        <RepoHeaderWindowMenuItems resolvedEntries={as([entry])} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  expect(screen.getByRole('menu')).toBeTruthy()
  expect(screen.queryByText('Open Project in New Window')).toBeNull()
})

it('takes no workspace dropped on another one as its child', () => {
  const { container } = render(
    <div data-worktree-drag-id="w" data-worktree-host-identity="local:w">
      <div data-worktree-card-parent-content="" />
    </div>
  )
  const target = container.querySelector('[data-worktree-card-parent-content]')
  if (!(target instanceof HTMLElement)) {
    throw new Error('no card')
  }
  target.getBoundingClientRect = () => new DOMRect(0, 0, 100, 60)
  expect(getWorktreeLineageDropTargetIdentity({ container, target, pointerY: 30 })).toBeNull()
})

it('has no microphone beside a message, even when dictation was turned on before', () => {
  const settings = getDefaultSettings('/home')
  settings.voice = { ...settings.voice!, enabled: true }
  const before = useAppStore.getState().settings
  useAppStore.setState({ settings })
  onTestFinished(() => useAppStore.setState({ settings: before }))
  const nothing = (): void => {}
  const actions = (launchPrompt: boolean): React.JSX.Element => (
    <TooltipProvider>
      <NativeChatComposerActions
        attachDisabled={false}
        dictationDisabled={false}
        sendDisabled={false}
        isWorking={false}
        isDictating={false}
        isDictationHoldMode={false}
        onAttach={nothing}
        onDictationToggle={nothing}
        onDictationHoldStart={nothing}
        onDictationHoldEnd={nothing}
        onSend={nothing}
        sessionOptionsSurface={null}
        sessionOptionsSnapshot={[]}
        launchPrompt={launchPrompt}
      />
    </TooltipProvider>
  )
  render(actions(false))
  expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Start dictation' })).toBeNull()
  cleanup()
  render(actions(true))
  expect(screen.queryByRole('button')).toBeNull()
  cleanup()
  render(
    <TooltipProvider>
      <BotItemQuickReplyRows
        quickReplies={[{ label: 'Yes', recommended: false }]}
        question="Merge it?"
        onPick={nothing}
        onOther={nothing}
        onAnswerInBox={nothing}
      />
    </TooltipProvider>
  )
  expect(screen.getByRole('textbox')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Start dictation' })).toBeNull()
  // Nor does its key start anything.
  expect(selectAppRootSurfaceVoiceEnabled({ settings })).toBe(false)
})

it.each([
  ['en', ['voice', 'dictation']],
  ['zh-Hant', ['語音', '聽寫', 'voice']]
] as const)(
  'finds no voice settings in the search of Settings in %s',
  async (language, queries) => {
    i18n.addResourceBundle('zh-Hant', 'translation', zhHant)
    await i18n.changeLanguage(language)
    onTestFinished(async () => {
      await i18n.changeLanguage('en')
      i18n.removeResourceBundle('zh-Hant', 'translation')
    })
    const results = buildSettingsSearchResults(
      buildSettingsNavigationMetadata({
        isMac: true,
        isWindows: false,
        isWebClient: false,
        repos: []
      }),
      () => undefined
    )
    expect(results.map((result) => result.section.id)).toContain('chat')
    for (const query of queries) {
      const found = rankSettingsSearchResults(query, results)
      expect(found.filter((result) => ['chat', 'voice'].includes(result.section.id))).toEqual([])
    }
  }
)

it('names the resource button without a count before one is known', () => {
  const name = (sessionCount: number | null): string =>
    getResourceManagerAriaLabel({ sessionCount, spaceScanReady: false })
  expect(name(null)).toBe('Resource Manager')
  expect(name(2)).toBe('Resource Manager, 2 terminal sessions')
})

it.each([
  ['zh-Hant', zhHant],
  ['zh', zh]
])('has the words of the side bar sections and of an empty chat list in %s', (_name, words) => {
  const sections = words.settings.sidebarSections
  for (const text of [sections.title, sections.description, sections.projects]) {
    expect(text).toMatch(/\p{Script=Han}/u)
  }
  expect(words.bots.chats.emptyHintChats).not.toMatch(/自動化|自动化|工作者/)
})
