// What the page could offer but Murcott cannot do yet. These entries are not shown anywhere: a button
// that answers with somebody else's recorded data is worse than none.
// Once one works, take its line out and it appears; tests/unbuilt-entries.test.mjs then asks which
// methods of the host stand behind it.
// This file stands alone (no imports): the tests read it without the page's packages.

const UNBUILT = {
  // Pages: the icon rail with its Customize menu, the side list, shortcuts and links to them.
  'page.tasks': 'No task source is connected.',
  'page.automations': 'Nothing runs on a schedule yet.',
  'page.artifacts': 'There is nowhere to publish to.',
  'page.skills': 'Skills are not read or shared yet.',
  'page.plugins': 'Plugins are not loaded.',
  'page.mobile': 'There is no phone app.',
  // Smaller entries.
  setupGuide:
    'The checklist counts steps this version does not have (side list, Milestones, Settings).',
  'statusBar.usage': 'Usage of the accounts is not read; every provider shows an error.',
  'help.feedback': 'Feedback has nobody to go to.',
  'help.links': 'Murcott has no public documents, changelog, repository or community pages.',
  'ai.commitMessage': 'No agent writes commit messages yet.',
  'ai.pullRequest': 'No agent writes pull request text yet.',
  'chat.modelMenu':
    'The host does not know which models a CLI has, so none is offered before a chat starts. A started chat names its model in words.',
  'bots.connections': 'Bots are reached in this window only: no Slack, Google or Composio sign-in.',
  'bots.schedule':
    'Nothing runs for a bot by itself: no looking around, no memory upkeep, no automations.',
  'bots.share': 'There is no place to publish a bot to or to fetch one from.',
  'bots.tools': 'A bot has the tools of its own CLI; none are added from here.',
  'bots.import': 'Agents of other apps are not looked for.',
  'bots.handWorkspace': 'A workspace cannot be moved to a bot: the bot would not hear of it.',
  'agent.handOff':
    'A conversation cannot be passed on: the host makes no summary and leaves no draft in a CLI.',
  'agent.fork': 'See agent.handOff: the new workspace would open without the conversation.',
  'workspace.sources':
    'No GitHub, GitLab, Linear or Jira is connected, so a workspace starts from a branch or a name.',
  'workspace.sleep': 'The host cannot put a workspace to sleep.',
  'window.second': 'There is one window.',
  'project.sourceControl':
    'A project page of fork sync, a GitHub account and commit texts by an agent: none of them works.',
  'statusBar.ports': 'Ports are not looked for.',
  'statusBar.ssh': 'Only this computer is supported.',
  // Panels at the right side, by the id of the tab.
  'panel.vault': 'Earlier conversations of the CLIs are not read.',
  'panel.ports': 'See statusBar.ports.',
  'panel.checks': 'No code host is connected, so there are no pull requests and no checks.',
  'panel.pr-checks': 'See panel.checks.',
  'panel.bot-connectors': 'See bots.connections.',
  'tip.voice-dictation': 'See settings.voice (the tip shown at the start).',
  // Settings, by the id of the section.
  'settings.accounts': 'Provider accounts are not managed; each CLI keeps its own sign-in.',
  'settings.voice': 'There is no speech recognition.',
  'settings.automations': 'See page.automations.',
  'settings.browser': 'There is no browser for agents.',
  'settings.computer-use': 'There is no computer use.',
  'settings.share-skills': 'See page.skills.',
  'settings.servers': 'Only this computer is supported.',
  'settings.ssh': 'Only this computer is supported.',
  'settings.mobile': 'See page.mobile.',
  'settings.mobile-emulator': 'See page.mobile.',
  'settings.tasks': 'See page.tasks.',
  'settings.artifacts': 'See page.artifacts.',
  'settings.shared-links': 'Nothing can be shared.',
  'settings.murcott-account': 'There are no Murcott accounts.',
  'settings.stats': 'Usage is not collected yet.',
  'settings.plugins': 'See page.plugins.',
  'settings.setup-guide': 'See setupGuide.',
  'settings.mcp-servers': 'The MCP servers of a CLI are not read or changed here.',
  'settings.integrations': 'No outside service can be connected.',
  'settings.linear': 'See settings.integrations.',
  'settings.session-history': 'See panel.vault.',
  // Parts of a section that is shown.
  'settings.updates': 'Neither the app nor a CLI is updated from here.',
  'settings.apiBudget': 'The host does not ask GitHub or GitLab for their limits.'
} as const

/** False while Murcott cannot do it. An id that is not listed is built. */
export function isBuilt(id: string): boolean {
  return !Object.hasOwn(UNBUILT, id)
}

export const UNBUILT_ENTRY_IDS: readonly string[] = Object.keys(UNBUILT)
