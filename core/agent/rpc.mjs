export function registerAgentRpc(host, agents) {
  host.method('preflight.detectAgents', () => agents.installed())
  host.method('preflight.refreshAgents', async () => ({ agents: await agents.refresh() }))
}
