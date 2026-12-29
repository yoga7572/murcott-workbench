// What the page could offer but Murcott cannot do yet. These entries are not shown anywhere: a button
// that answers with somebody else's recorded data is worse than none.
// Once one works, take its line out and it appears; tests/unbuilt-entries.test.mjs then asks which
// methods of the host stand behind it.
// This file stands alone (no imports): the tests read it without the page's packages.

const UNBUILT = {
  // Pages: the icon rail with its Customize menu, the side list, shortcuts and links to them.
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
  'chat.dictation': 'See settings.voice (the microphone beside a message, and its keys).',
  'bots.connections': 'Bots are reached in this window only: no Slack, Google or Composio sign-in.',
  'bots.schedule':
    'Nothing runs for a bot by itself: no looking around, no memory upkeep, no automations.',
  'bots.share': 'There is no place to publish a bot to or to fetch one from.',
  'bots.tools': 'A bot has the tools of its own CLI; none are added from here.',
  'bots.templates':
    'The host keeps no purpose or skills of a bot and refuses to make one from a template.',
  'bots.setup':
    'Of a bot that exists the host changes its name, picture and pause only. Agent, model and effort are picked when it is made; the permission mode has its menu beside the chat.',
  'bots.project': 'A bot belongs to no project, and none hands it a secret.',
  'bots.notifyWhich': 'The host does not keep which notices a bot sends. All of them can be muted.',
  'bots.pictureUpload': 'The host keeps the name of a picture, not an image file.',
  'bots.itemsStale': 'A bot has no list of items, and the host does not keep this number.',
  'bots.memoryHistory': 'Changes to the memory of a bot are not recorded, so none can be undone.',
  'bots.memoryEdit':
    'The host has no method to add, reword or drop one line of the memory. The file can be opened and edited.',
  'bots.items': 'See bots.itemsStale; without a list there is no next or previous item.',
  'bots.import': 'Agents of other apps are not looked for.',
  'bots.handWorkspace': 'A workspace cannot be moved to a bot: the bot would not hear of it.',
  'agent.handOff':
    'A conversation cannot be passed on: the host makes no summary and leaves no draft in a CLI.',
  'agent.fork': 'See agent.handOff: the new workspace would open without the conversation.',
  'workspace.sources':
    'No GitHub, GitLab, Linear or Jira is connected, so a workspace starts from a branch or a name.',
  'workspace.lineage': 'The host refuses to put one workspace under another.',
  'workspace.sparse': 'The host cannot save a sparse preset or check out part of a worktree.',
  'workspace.links':
    'No code host or task service is asked, so a link to a review or a task is refused or stays empty.',
  'workspace.prCards':
    'No pull request is read, so a card that puts it first has nothing to put there. Whoever had picked it gets the usual card.',
  'workspace.sleep': 'The host cannot put a workspace to sleep.',
  'browser.tabs': 'No web page opens in a tab.',
  'window.second': 'There is one window.',
  'project.sourceControl':
    'A project page of fork sync, a GitHub account and commit texts by an agent: none of them works.',
  'project.issueCommand': 'The host does not save this command, and nothing would run it.',
  'statusBar.ports': 'Ports are not looked for.',
  'statusBar.ssh': 'Only this computer is supported.',
  // Panels at the right side, by the id of the tab.
  // Parts of the panel of earlier conversations.
  'sessions.delete': 'Murcott deletes no conversation of a CLI.',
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
  'settings.artifacts': 'See page.artifacts.',
  'settings.tasks': 'External issue services are unavailable.',
  'settings.shared-links': 'Nothing can be shared.',
  'settings.murcott-account': 'There are no Murcott accounts.',
  'settings.stats': 'Usage is not collected yet.',
  'settings.plugins': 'See page.plugins.',
  'settings.setup-guide': 'See setupGuide.',
  'settings.mcp-servers': 'The MCP servers of a CLI are not read or changed here.',
  'settings.integrations': 'No outside service can be connected.',
  'settings.session-history':
    'Conversations are searched without being asked to; there is nothing to set.',
  'settings.linear': 'See settings.integrations.',
  // Parts of a section that is shown.
  'settings.updates': 'Neither the app nor a CLI is updated from here.',
  'settings.cliCommand': 'The murcott command is not put on the PATH from here.',
  'settings.cliSkill': 'See page.skills.',
  'settings.apiBudget': 'The host does not ask GitHub or GitLab for their limits.'
} as const

/** False while Murcott cannot do it. An id that is not listed is built. */
export function isBuilt(id: string): boolean {
  return !Object.hasOwn(UNBUILT, id)
}

export const UNBUILT_ENTRY_IDS: readonly string[] = Object.keys(UNBUILT)
