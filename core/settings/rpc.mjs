// The page's way to the host's settings. Changes are told as `settingsChanged` with the client events.
// The capabilities are the page's names for what mutateAgentLaunch understands.
export const SETTINGS_CAPABILITIES = ['settings.agent-launch.v1', 'settings.agent-launch.choices.v1', 'settings.agent-launch.auto-permissions.v1',
  'settings.agent-permission.v1', 'runtime.settings-changed-event.v1']

export function registerSettingsRpc(host, settings) {
  const all = () => ({ settings: settings.wire() })
  host.method('settings.get', all)
  host.method('settings.update', patch => { settings.update(patch); return all() })
  host.method('settings.updatePRBotAuthorOverride', params => { settings.markBotAuthor(params); return all() })
  host.method('settings.getAgentLaunch', () => ({ settings: settings.agentLaunch() }))
  host.method('settings.mutateAgentLaunch', mutation => ({ settings: settings.mutateAgentLaunch(mutation) }))
  host.method('settings.getTerminalQuickCommands', () => ({ terminalQuickCommands: settings.quickCommands() }))
  host.method('settings.updateTerminalQuickCommands', params => ({ terminalQuickCommands: settings.changeQuickCommands(params) }))
  // Only what was set: a page takes over whatever comes back here as its own view, widths and sorting.
  host.method('ui.get', () => ({ ui: settings.ui() }))
  host.method('ui.set', patch => ({ ui: settings.setUi(patch) }))
  host.method('ui.recordFeatureInteraction', id => ({ ui: settings.interacted(id) }))
  // A whole page at once: before it is drawn, and whenever it wrote something down for itself.
  host.method('preferences.load', () => settings.load())
  host.method('preferences.save', change => settings.save(change ?? undefined))
}
