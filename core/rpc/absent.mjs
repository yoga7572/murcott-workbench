// A host with the person's own projects still lets recorded and example answers stand in for what it
// does not have. Most of those say nothing: no accounts, no sessions, no settings of its own. They are
// named here, one by one after reading them, and sent as `empty`, which the page does not count as
// demo data. Whatever is not named keeps its label, so "Demo data" is shown when something on the
// screen may really be made up. A method that gets a real handler takes its line out of here.
const SAY_NOTHING = new Set([
  'accounts.list', 'accounts.subscribe', 'agentActivity.marks', 'agentActivity.orchestration', 'agentCliUpdate.check', 'agentCliUpdate.subscribe',
  'automation.list', 'bots.roster',
  'host.gitBash.isAvailable', 'host.pwsh.isAvailable', 'host.wsl.isAvailable', 'host.wsl.listDistros',
  'jira.status', 'linear.status', 'settings.get', 'skills.discover', 'ssh.listRemovedTargetLabels', 'ssh.listTargetSummaries',
  'ui.get', 'ui.set', 'workspaceCleanup.reportUnsavedEditors', 'workspacePorts.scan',
  // Answered with null by the last layer: the page asks after something that cannot be there.
  'agentSession.handoffStatus', 'agentSession.hold', 'agentSession.release', 'aiVault.resolveSessionTitles',
  'orchestration.sessionWorkers', 'orchestration.workerDockRead', 'terminal.subscribeClaudeAgentViews'
])
export const saysNothing = method => SAY_NOTHING.has(method)
export const EMPTY_ANSWERS = [...SAY_NOTHING]

/** Where the recorded answer is about somebody else's window or computer, the host gives its own. */
export function registerOwn(host, { capabilities }) {
  // Never the recorded one: it claims hundreds of things the recording host could do.
  host.method('status.get', (_params, { runtimeId }) => ({ runtimeId, rendererGraphEpoch: 1, graphStatus: 'ready', authoritativeWindowId: null,
    liveTabCount: 0, liveLeafCount: 0, runtimeProtocolVersion: 3, minCompatibleRuntimeClientVersion: 2,
    capabilities, appVersion: '0.1.0', hostPlatform: process.platform, machineName: 'Murcott' }))
  // The page takes over whatever comes back here as its own view, widths and sorting.
  host.method('ui.recordFeatureInteraction', () => ({ ui: {} }))
  host.stream('layout.subscribe', (_params, { id }, out) => { out.result({ type: 'snapshot', subscriptionId: 'layout-' + id, workspaces: [] }) })
}
