// Whatever the page offers is answered by this host itself: never from a recording of another one, and
// never with the example project. What cannot be answered yet is listed as not built, and is not shown.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { startHost } from '../core/rpc/main.mjs'
import { isBuilt, UNBUILT_ENTRY_IDS } from '../desktop/src/shared/murcott/unbuilt-entries.ts'

const page = name => readFileSync(new URL('../desktop/src/renderer/src/components/' + name, import.meta.url), 'utf8')
const settings = ['settings.get', 'settings.update', 'preferences.load', 'preferences.save']
// What stands behind each entry that can be seen, read off the page's own requests in the real window.
// An entry that becomes visible needs a line here.
const BEHIND = {
  'page.tasks': ['tasks.state', 'tasks.settings', 'tasks.get', 'tasks.start', 'tasks.judge', 'tasks.candidateDiff', 'tasks.terminal'],
  'settings.general': [...settings, 'worktree.list'], 'settings.advanced': settings, 'settings.dev': settings,
  'settings.agents': [...settings, 'settings.getAgentLaunch', 'settings.mutateAgentLaunch', 'preflight.detectAgents', 'agentHooks.getClaudeSideloadPolicy'],
  'settings.bots': [...settings, 'bots.list', 'google.status', 'bots.composio.key'], 'settings.chat': settings, 'settings.orchestration': settings,
  'settings.workspace-cleanup': settings, 'settings.input': settings, 'settings.floating-workspace': settings,
  'settings.terminal': settings, 'settings.quick-commands': ['settings.getTerminalQuickCommands', 'settings.updateTerminalQuickCommands'],
  'settings.git': [...settings, 'preflight.check'], 'settings.appearance': [...settings, 'ui.get', 'ui.set'],
  'settings.notifications': settings, 'settings.shortcuts': ['preferences.load', 'preferences.save'],
  'settings.privacy': settings, 'settings.developer-permissions': settings, 'settings.experimental': settings
}

test('every page of the rail and every section of Settings is either answered here or not shown', () => {
  const rail = page('app-rail/app-rail-layout.ts').match(/APP_RAIL_DESTINATION_IDS = \[([^\]]+)\]/)[1].match(/[a-z-]+/g).map(id => 'page.' + id)
  const sections = [...page('settings/navigation/settings-pages.ts').matchAll(/members: \[([^\]]+)\]/g)].flatMap(m => m[1].match(/[a-z-]+/g)).map(id => 'settings.' + id)
  assert.ok(rail.length >= 6 && sections.length > 30)
  const known = new Set([...rail, ...sections, 'settings.setup-guide'])
  assert.deepEqual([...known].filter(id => isBuilt(id) && !BEHIND[id]), [], 'say which methods stand behind these')
  assert.deepEqual(Object.keys(BEHIND).filter(id => !known.has(id) || !isBuilt(id)), [], 'these are not shown')
  // A line that names nothing hides nothing.
  const source = ['page', 'settings'].map(kind => UNBUILT_ENTRY_IDS.filter(id => id.startsWith(kind + '.'))).flat()
  assert.deepEqual(source.filter(id => !known.has(id) && !['settings.updates', 'settings.apiBudget', 'settings.cliSkill', 'settings.cliCommand'].includes(id)), [])
})

test('each entry that is not built is asked for where it would be drawn', () => {
  const places = {
    'setupGuide': ['sidebar/chrome/SidebarNav.tsx', 'sidebar/chrome/SidebarSettingsHelpMenu.tsx', 'app-rail/AppRail.tsx', 'settings/navigation/SettingsSidebar.tsx'],
    'statusBar.usage': ['status-bar/StatusBarSurface.tsx', 'status-bar/composition/StatusBarVisibilityMenu.tsx', 'status-bar/composition/use-available-status-bar-toggles.ts', 'settings/appearance/AppearanceWindowSidebarSection.tsx', 'settings/appearance/appearance-search.ts'],
    'statusBar.ports': ['status-bar/StatusBarSurface.tsx', 'status-bar/composition/StatusBarVisibilityMenu.tsx', 'sidebar/workspace-card/surface/worktree-card-display-menu.tsx',
      'sidebar/workspace-card/surface/worktree-card-option-items.tsx', 'sidebar/workspace-card/template/WorktreeCardDisplayTiles.tsx'],
    'statusBar.ssh': ['status-bar/StatusBarSurface.tsx', 'status-bar/composition/StatusBarVisibilityMenu.tsx'],
    'help.feedback': ['sidebar/chrome/HelpMenuItems.tsx', 'terminal-pane/errors/TerminalErrorToast.tsx'],
    'help.links': ['sidebar/chrome/HelpMenuItems.tsx', 'onboarding/landing/Landing.tsx'],
    'ai.commitMessage': ['right-sidebar/source-control/commit/commit-area.tsx'],
    'ai.pullRequest': ['right-sidebar/hosted-review/creation/useCreatePullRequestDialogFields.ts'],
    'bots.schedule': ['bots/BotActivityPanel.tsx', 'bots/settings-view/BotSettingsRoot.tsx'],
    'bots.share': ['bots/BotPanelHeader.tsx', 'bots/BotSidebarNewMenu.tsx', 'bots/settings-view/BotSettingsRoot.tsx', 'bots/templates/BotTemplatesDialog.tsx'],
    'bots.tools': ['bots/settings-view/BotSettingsRoot.tsx'],
    'bots.import': ['bots/BotSidebarNewMenu.tsx', 'bots/NewBotDialog.tsx'],
    'bots.templates': ['bots/BotSidebarNewMenu.tsx', 'bots/NewBotDialogFooter.tsx', 'bots/NewBotDialog.tsx', 'bots/templates/bot-template-palette-source.tsx', 'worktree-jump/worktree-jump-palette-bot-scope-entries.ts'],
    'bots.setup': ['bots/settings-view/BotSettingsRoot.tsx', 'bots/bot-settings-open.ts'],
    'bots.project': ['bots/settings-view/BotSettingsRoot.tsx', 'bots/BotProjectPicker.tsx'],
    'bots.notifyWhich': ['bots/settings-view/BotSettingsRoot.tsx'],
    'bots.pictureUpload': ['bots/BotPicturePicker.tsx', 'bots/use-bot-avatar-intake.ts', 'bots/settings-view/use-bot-picture-paste.ts'],
    'bots.memoryEdit': ['settings/bots/BotMemoryList.tsx'],
    'bots.items': ['settings/shortcuts/shortcut-groups.ts', 'bots/items/use-bot-item-chords.ts'],
    'browser.tabs': ['settings/shortcuts/shortcut-groups.ts', 'terminal/keyboard-shortcuts/terminal-workspace-keydown.ts'],
    'settings.servers': ['bots/BotRunsOnPicker.tsx'],
    'settings.cliCommand': ['settings/general/GeneralPane.tsx', 'settings/general/general-search.ts'],
    'bots.itemsStale': ['bots/settings-view/BotSettingsRoot.tsx'],
    'bots.memoryHistory': ['settings/bots/BotMemoryPanel.tsx'],
    'bots.handWorkspace': ['bots/hand-to-bot/WorktreeHandToBotMenuItem.tsx'],
    'sessions.delete': ['right-sidebar/ai-vault/session-list/AiVaultSessionActionMenuItems.tsx'],
    'agent.handOff': ['right-sidebar/ai-vault/session-list/AiVaultVirtualRow.tsx', 'terminal-pane/session-continuation/terminal-agent-session-continuation.ts', 'native-chat/pane/actions/use-native-chat-hand-off.tsx', 'native-chat/usage/NativeChatUsageLimitActions.tsx'],
    'agent.fork': ['terminal-pane/context-menu/TerminalContextMenu.tsx'],
    'workspace.sources': ['new-workspace/source-search/use-smart-workspace-field-availability.ts', 'new-workspace/source-search/use-work-item-source-search.ts', 'new-workspace/source-search/use-work-item-source-foundation.ts', 'new-workspace/name-field/smart-workspace-name-field-copy.ts'],
    'workspace.lineage': ['sidebar/worktree-list/drag/worktree-lineage-drag-drop.ts', 'sidebar/workspace-actions/context-menu/WorktreeContextMenuSubMenus.tsx', 'settings/shortcuts/shortcut-groups.ts', 'new-workspace/composer/NewWorkspaceComposerAdvancedSection.tsx'],
    'workspace.sparse': ['new-workspace/composer/NewWorkspaceComposerAdvancedSection.tsx', 'settings/repository/worktrees/SparsePresetSettingsSection.tsx', 'settings/repository/worktrees/repository-git-worktree-search-entries.ts'],
    'workspace.links': ['sidebar/worktree-list/controls/SidebarGroupByToggle.tsx', 'sidebar/workspace-card/surface/worktree-card-display-menu.tsx', 'sidebar/workspace-card/surface/worktree-card-option-items.tsx', 'sidebar/workspace-card/template/WorktreeCardDisplayTiles.tsx', 'sidebar/workspace-card/metadata/WorktreeMetaDialogDraft.tsx', 'sidebar/workspace-card/review/WorktreeCardLinkedItemsSection.tsx', 'sidebar/workspace-card/details/WorktreeCardMeta.tsx'],
    'project.issueCommand': ['settings/repository/hooks/RepositoryHooksSection.tsx', 'settings/repository/hooks/repository-git-hooks-search-entries.ts'],
    'workspace.sleep': ['sidebar/workspace-actions/sleep/WorkspaceSleepMenuItems.tsx'],
    'window.second': ['sidebar/worktree-list/rows/RepoHeaderWindowMenuItems.tsx', 'sidebar/workspace-actions/context-menu/WorktreeWindowMenuItems.tsx', 'sidebar/workspace-actions/context-menu/WorktreeContextMenuPopup.tsx', 'bots/BotRowContextMenu.tsx', 'bots/BotBatchContextMenu.tsx', 'tab-bar/pane-actions/tab-window-menu-model.ts',
      '../lib/workspace/ownership/window-drop.ts', '../lib/workspace/ownership/move-active-tab-to-new-window.ts', 'bots/use-bot-sidebar-reorder.ts'],
    'project.sourceControl': ['settings/repository/project/ProjectSettingsHub.tsx', 'settings/repository/repository-search.ts'],
    'settings.mcp-servers': ['settings/repository/project/ProjectSettingsHub.tsx', 'settings/repository/repository-search.ts'],
    'settings.browser': ['settings/repository/project/ProjectSettingsHub.tsx', 'settings/repository/project/ProjectSettingsSubpageView.tsx', 'settings/repository/RepositoryIdentitySearchRows.tsx', 'settings/repository/repository-search.ts'],
    'settings.integrations': ['settings/repository/project/ProjectSettingsHub.tsx', 'settings/repository/project/ProjectSettingsSubpageView.tsx', 'settings/repository/RepositoryIdentitySearchRows.tsx', 'settings/repository/repository-search.ts'],
    'settings.murcott-account': ['bots/settings-view/BotComputerPage.tsx'],
    'bots.connections': ['bots/settings-view/BotSettingsRoot.tsx', 'settings/bots/BotSettingsGroups.tsx', 'settings/bots/BotsSettingsPane.tsx'],
    'chat.modelMenu': ['native-chat/session/options/controls/NativeChatSessionOptionPickers.tsx'],
    'settings.updates': ['sidebar/chrome/HelpMenuItems.tsx', 'settings/general/GeneralPane.tsx', 'settings/agents/AgentsPane.tsx', 'settings/general/general-search.ts'],
    'settings.cliSkill': ['settings/cli/install/CliSection.tsx', 'settings/general/general-search.ts'],
    'settings.voice': ['settings/shortcuts/shortcut-groups.ts', 'settings/navigation/build-settings-navigation-metadata.ts'],
    'chat.dictation': ['native-chat/composer/controls/NativeChatComposerActions.tsx', 'native-chat/composer/controls/NativeChatDictationButton.tsx', 'bots/items/use-bot-item-other-dictation.ts', '../app-shell/root-surfaces/app-root-surface-settings.ts'],
    'page.tasks': ['settings/appearance/AppearanceWindowSidebarSection.tsx', 'settings/appearance/appearance-sidebar-search.ts', 'settings/shortcuts/shortcut-groups.ts', '../lib/app-commands/app-command-handlers.ts'],
    'page.plugins': ['settings/shortcuts/shortcut-groups.ts', '../lib/app-commands/plugin-settings-shortcut-handler.ts'],
    'workspace.prCards': ['../store/appearance/worktree-card-style.ts', 'settings/appearance/appearance-worktree-card-style-search.ts'],
    'page.automations': ['../../../shared/workspace-view/workspace-view-options.ts', 'sidebar/worktree-list/controls/SidebarFilter.tsx', 'activity/thread-list/activity-scope-filter-controls.tsx', 'sidebar/workspace-card/surface/worktree-card-display-menu.tsx', 'sidebar/workspace-card/surface/worktree-card-option-items.tsx', 'bots/BotChatsPanel.tsx', 'settings/appearance/AppearanceWindowSidebarSection.tsx', 'settings/appearance/appearance-sidebar-search.ts', 'settings/general/general-confirmations-search.ts'],
    'page.artifacts': ['settings/general/general-confirmations-search.ts'],
    'page.mobile': ['settings/appearance/AppearanceWindowSidebarSection.tsx', 'settings/appearance/appearance-sidebar-search.ts', 'settings/general/general-confirmations-search.ts'],
    'panel.checks': ['settings/shortcuts/shortcut-groups.ts'],
    'panel.ports': ['settings/shortcuts/shortcut-groups.ts'],
    'settings.apiBudget': ['settings/page/settings-git-task-section-renderers.tsx']
  }
  for (const [id, files] of Object.entries(places)) for (const file of files) assert.ok(page(file).includes(`isBuilt('${id}')`), `${file}: ${id}`)
  assert.ok(page('app-rail/app-rail-destinations.ts').includes('isBuilt(`page.${id}`)'))
  assert.ok(page('settings/navigation/build-settings-navigation-metadata.ts').includes('isBuilt(`settings.${section.id}`)'))
  assert.ok(page('feature-tips/feature-tip-startup-gate.ts').includes('isBuilt(`tip.${tip.id}`)'))
  assert.ok(page('right-sidebar/activity-bar/right-sidebar-default-activity-items.ts').includes('isBuilt(`panel.${item.id}`)'))
  assert.ok(page('../lib/app-commands/app-command-handlers.ts').includes('isBuilt(`panel.${tab}`)'))
  const panels = new Set([...page('right-sidebar/activity-bar/right-sidebar-default-activity-items.ts').matchAll(/\bid: '([a-z-]+)'/g)].map(m => 'panel.' + m[1]))
  assert.deepEqual(UNBUILT_ENTRY_IDS.filter(id => id.startsWith('panel.') && !panels.has(id)), [])
  const listed = UNBUILT_ENTRY_IDS.filter(id => !id.startsWith('page.') && !id.startsWith('tip.') && !id.startsWith('panel.') && !id.startsWith('settings.'))
  assert.deepEqual(listed.filter(id => !places[id]), [])
})

test('the card for the first bot promises no scheduled work, in any language', () => {
  const dir = new URL('../desktop/src/renderer/src/i18n/locales/', import.meta.url)
  const scheduled = { de: /plan/i, en: /schedul/i, es: /program|planific/i, fr: /planif|programm/i, ja: /予約|予定|スケジュール/, ko: /예약|일정/, pt: /agend|program/i,
    ru: /планир|распис/i, tr: /planla|zamanla/i, zh: /排程|计划|定时|安排/, 'zh-Hant': /排程|排定|定時|安排/ }
  assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).sort(), Object.keys(scheduled).sort())
  for (const [language, word] of Object.entries(scheduled)) {
    const said = JSON.parse(readFileSync(new URL(language + '.json', dir), 'utf8')).bots.section.emptyCardDetail
    assert.ok(said); assert.doesNotMatch(said, word, language)
  }
})

test('what stands behind the visible entries is answered by this host, not from a recording', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'entries-')); t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(path.join(dir, 'static')); writeFileSync(path.join(dir, 'static/index.html'), '<!doctype html>')
  const started = await startHost({ token: 'entries-token', staticDir: path.join(dir, 'static'), stateDir: path.join(dir, 'state') })
  t.after(() => started.close())
  const got = [], client = started.host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
  for (const method of new Set(Object.values(BEHIND).flat())) {
    // Agents come with a terminal backend; tests/agent-tabs.test.mjs has them.
    if (method === 'preflight.detectAgents') continue
    await client.onText(JSON.stringify({ id: method, method, params: {} }))
    const answer = got.find(r => r.id === method)
    assert.ok(['real', 'empty'].includes(answer._meta?.source) || answer.ok === false, `${method}: ${answer._meta?.source}`)
  }
})
