// Sample plugin runs in a lazily forked plain-Node worker; its default export receives commands, events and capability-gated host API.
export default function activate(murcott) {
  murcott.commands.register('hello-ping', async () => {
    const stored = await murcott.host.call('storage.get', { key: 'pings' })
    const count = (typeof stored?.value === 'number' ? stored.value : 0) + 1
    await murcott.host.call('storage.set', { key: 'pings', value: count })
    // A string result is shown as-is in Murcott; objects are shown as JSON.
    return count === 1 ? 'Pong! First ping.' : `Pong! ${count} pings so far.`
  })

  murcott.events.on('workspace.created', async (payload) => {
    murcott.log(`${payload.kind} created: ${payload.workspaceId} at ${payload.path}`)
    await murcott.host.call('notifications.show', {
      title: 'Workspace created',
      body: payload.path
    })
  })

  murcott.events.on('agent.status.changed', (payload) => {
    murcott.log(`agent status: ${payload.state} in ${payload.workspaceId ?? 'unknown workspace'}`)
  })
}
