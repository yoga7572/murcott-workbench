import '../assets/renderer.css'

import { toast } from 'sonner'
import { installOsFileDropCancellationGuard } from '../lib/files/drop/os-file-drop-cancellation-guard'
import { installTerminalThemeSource } from '../lib/terminal/themes/terminal-theme-source'
import { installBodyOverlayAttributes } from '../lib/overlay-interaction/body-overlay-attributes'
import { installAppKeyboardRouter } from '../lib/keyboard/app-keyboard-router'
import { installLocalRuntimeEnvironment, takeLocalHostToken } from './local-runtime-environment'
import { installHostCopy } from './preload-api/preferences/host-copy'
import { callRuntimeResult } from './runtime/client/web-runtime-calls'
import { installWebPreloadApi } from './web-preload-api'

// The shell window's entry: same app as main.tsx, connected to the local host without pairing.
installOsFileDropCancellationGuard()
installBodyOverlayAttributes()
installAppKeyboardRouter()

function sayNotKept(error: unknown): void {
  console.error('Settings were not kept by the host:', error)
  void import('@/i18n/i18n').then(({ translate }) =>
    toast.error(translate('settings.hostCopy.notKept', 'Your settings could not be saved'), {
      id: 'settings-not-kept',
      description: error instanceof Error ? error.message : String(error)
    })
  )
}

async function start(): Promise<void> {
  const token = takeLocalHostToken(window)
  if (token) {
    installLocalRuntimeEnvironment(window.location.host, token)
    await Promise.all([
      installHostCopy(callRuntimeResult, sayNotKept),
      installTerminalThemeSource(callRuntimeResult)
    ])
    installWebPreloadApi()
    // Why: imported after the preload API, which the app store reads.
    void import('./window-shortcuts').then((shortcuts) => shortcuts.installWindowShortcuts())
    void Promise.all([import('./window-awake'), import('../store')]).then(
      ([awake, { useAppStore }]) => awake.installWindowAwake(useAppStore)
    )
  }
  const { renderLocalRoot } = await import('./local-root')
  renderLocalRoot(token !== null)
}

void start()
