import { RpcError } from './host.mjs'

// A host with the person's own projects still lets recorded and example answers stand in for what it
// does not have. Most of those say nothing: no accounts, no sessions. They are
// named here, one by one after reading them, and sent as `empty`, which the page does not count as
// demo data. Whatever is not named keeps its label, so "Demo data" is shown when something on the
// screen may really be made up. A method that gets a real handler takes its line out of here.
const SAY_NOTHING = new Set([
  // Murcott adds no plugin to a CLI, so there is nothing an organisation could refuse.
  'agentHooks.getClaudeSideloadPolicy',
  'accounts.list', 'accounts.subscribe', 'agentActivity.marks', 'agentActivity.orchestration', 'agentCliUpdate.check', 'agentCliUpdate.subscribe',
  'automation.list', 'bots.roster',
  'host.gitBash.isAvailable', 'host.pwsh.isAvailable', 'host.wsl.isAvailable', 'host.wsl.listDistros',
  'jira.status', 'linear.status', 'skills.discover', 'stats.summary', 'ssh.listRemovedTargetLabels', 'ssh.listTargetSummaries',
  'workspaceCleanup.reportUnsavedEditors', 'workspacePorts.scan',
  // Answered with null by the last layer: the page asks after something that cannot be there.
  'agentSession.handoffStatus', 'agentSession.hold', 'agentSession.release', 'aiVault.resolveSessionTitles',
  'orchestration.sessionWorkers', 'orchestration.workerDockRead', 'terminal.subscribeClaudeAgentViews'
])
export const saysNothing = method => SAY_NOTHING.has(method)
export const EMPTY_ANSWERS = [...SAY_NOTHING]

// Services nobody is signed in to, and lists Murcott does not keep. Each is the page's own form of "none",
// read off the type it parses the answer with: a null in its place takes a part of the page down.
const nobody = { configured: false, source: 'none', credentialProtection: null, account: null, authMode: null, email: null, baseUrl: null }
const NONE = {
  'bitbucket.status': nobody,
  'jira.readStatus': { connected: false, viewer: null, sites: [], activeSiteId: null, selectedSiteId: null, credentialProtection: null },
  // Which GitHub repository a project is: asked for its picture, and by the search for issues.
  'github.repoSlug': null,
  'github.listWorkItems': { items: [], sources: { issues: null, prs: null, originCandidate: null, upstreamCandidate: null } },
  'github.countWorkItems': 0,
  'gitlab.listWorkItems': { items: [], page: 1, perPage: 20, totalCount: 0, totalPages: 0 },
  // The page's own word for "the host cannot say": no list of models, and no reason to think a chat cannot start.
  'agentSession.modelCatalog': { origin: 'unknown' },
  // The servers a person added to Murcott itself; those in a CLI's own files are not looked at.
  'mcpServers.list': { servers: [], agentFiles: { grok: false, cursor: false, droid: false, antigravity: false } },
  'mcpServers.problems': { problems: {} },
  'mcpServers.sessions.stale': { count: 0, restartable: 0 }
}
// The page asks for these only where the host claims it can do them, and has its own way when it cannot.
const UNKNOWN = ['agentActivity.mark', 'terminalDaemon.limit', 'skills.planBundledMurcott', 'project.list', 'projectHostSetup.list']

/** Where the recorded answer is about somebody else's window or computer, the host gives its own. */
export function registerOwn(host, { capabilities }) {
  // Never the recorded one: it claims hundreds of things the recording host could do.
  host.method('status.get', (_params, { runtimeId }) => ({ runtimeId, rendererGraphEpoch: 1, graphStatus: 'ready', authoritativeWindowId: null,
    liveTabCount: 0, liveLeafCount: 0, runtimeProtocolVersion: 3, minCompatibleRuntimeClientVersion: 2,
    capabilities, appVersion: '0.1.0', hostPlatform: process.platform, machineName: 'Murcott' }))
  // Nothing is signed in: the page reads these as objects, and a null would take it down.
  host.method('google.status', () => ({ client: null, accounts: [], defaultAccount: null, bots: [] }))
  host.method('bots.composio.key', () => ({ key: 'none', hint: null }))
  for (const [name, answer] of Object.entries(NONE)) host.method(name, () => structuredClone(answer))
  for (const name of UNKNOWN) host.method(name, () => { throw new RpcError('method_not_found', 'Unknown method') })
  // Earlier conversations of the CLIs are not read.
  host.method('aiVault.listSessions', () => ({ sessions: [], issues: [], scannedAt: new Date().toISOString() }))
  host.stream('layout.subscribe', (_params, { id }, out) => { out.result({ type: 'snapshot', subscriptionId: 'layout-' + id, workspaces: [] }) })
}
