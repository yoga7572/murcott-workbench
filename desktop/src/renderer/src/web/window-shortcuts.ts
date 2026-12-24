// Why: the desktop app catches window shortcuts (Go to File, New Workspace, index jumps, ...) in its
// main process. The Murcott window has no such catcher, so the page resolves the same list here, with
// the router the app already uses for windows that have none.
import { createKeyboardDoubleTapReader } from '../hooks/app-commands/keyboard-double-tap-reader'
import { createSecondaryWindowShortcutRouter } from '../hooks/app-commands/secondary-window-shortcut-routing'
import { shortcutPlatform } from '../app-shell/chrome/app-window-chrome'
import { addAppKeyListener } from '../lib/keyboard/app-keyboard-router'
import { showTerminalShortcutCaptureNotification } from '../lib/notifications/terminal-shortcut-capture-notification'
import { selectFloatingWorkspaceShortcutsActive } from '../store/slices/keybindings/floating-workspace-shortcuts-selector'
import { useAppStore } from '../store'

export function installWindowShortcuts(): void {
  const doubleTap = createKeyboardDoubleTapReader()
  const route = createSecondaryWindowShortcutRouter((actionId, context, state) => {
    if (
      context === 'terminal' &&
      (state.terminalShortcutPolicy ?? 'murcott-first') === 'murcott-first'
    ) {
      showTerminalShortcutCaptureNotification({
        actionId,
        platform: shortcutPlatform,
        keybindings: state.keybindings
      })
    }
  })
  addAppKeyListener(
    'keydown',
    (event) => {
      const state = useAppStore.getState()
      route(event, doubleTap.readKeyDown(event), {
        keybindings: state.keybindings,
        terminalShortcutPolicy: state.settings?.terminalShortcutPolicy,
        floatingWorkspaceShortcutsActive: selectFloatingWorkspaceShortcutsActive(state),
        // Why: plugin key claims need the plugin catalog, which the host does not serve yet.
        pluginCommands: []
      })
    },
    { first: true }
  )
  addAppKeyListener('keyup', doubleTap.readKeyUp)
  window.addEventListener('blur', () => doubleTap.reset())
}
