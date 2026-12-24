import '../assets/renderer.css'

import { Suspense } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import ReactDOM from 'react-dom/client'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import { I18nProvider } from '../i18n/I18nProvider'
import { useTranslate } from '@/i18n/use-translate'
import { installOsFileDropCancellationGuard } from '../lib/files/drop/os-file-drop-cancellation-guard'
import { installBodyOverlayAttributes } from '../lib/overlay-interaction/body-overlay-attributes'
import { installAppKeyboardRouter } from '../lib/keyboard/app-keyboard-router'
import { installLocalRuntimeEnvironment, takeLocalHostToken } from './local-runtime-environment'
import { installWebPreloadApi } from './web-preload-api'

// The shell window's entry: same app as main.tsx, connected to the local host without pairing.
installOsFileDropCancellationGuard()
installBodyOverlayAttributes()
installAppKeyboardRouter()

const token = takeLocalHostToken(window)
if (token) {
  installLocalRuntimeEnvironment(window.location.host, token)
  installWebPreloadApi()
  // Why: imported after the preload API, which the app store reads.
  void import('./window-shortcuts').then((shortcuts) => shortcuts.installWindowShortcuts())
  void Promise.all([import('./window-awake'), import('../store')]).then(([awake, { useAppStore }]) =>
    awake.installWindowAwake(useAppStore)
  )
}
const App = lazy(() => import('../App'))

function LocalRoot(): React.JSX.Element {
  const t = useTranslate()
  if (!token) {
    throw new Error('This page must be opened by the Murcott window: the host token is missing.')
  }
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="web.root"
      surface="web-root"
      title={t('app.recoverableError.webTitle', 'Murcott web hit a renderer error.')}
      description={t(
        'app.recoverableError.webDescription',
        'Retry the web client or reconnect to the paired runtime.'
      )}
    >
      <Suspense fallback={<div className="min-h-dvh bg-background" />}>
        <App />
      </Suspense>
    </RecoverableRenderErrorBoundary>
  )
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <I18nProvider>
    <LocalRoot />
  </I18nProvider>
)
