import { Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import { I18nProvider } from '../i18n/I18nProvider'
import { startFirstRun } from '../components/murcott-identity/first-run-on-start'
import { LocalRoomReturn } from './local-room-return'

// Loaded once the preload API stands and this browser's storage holds the host's copy: the app store
// and the panels read both while they are being imported.
const App = lazy(() => import('../App'))

function LocalRoot({ connected }: { connected: boolean }): React.JSX.Element {
  const t = useTranslate()
  if (!connected) {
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
      <Suspense fallback={<div data-local-waking="" className="min-h-dvh bg-background" />}>
        <App />
        <LocalRoomReturn />
      </Suspense>
    </RecoverableRenderErrorBoundary>
  )
}

export function renderLocalRoot(connected: boolean): void {
  ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
    <I18nProvider>
      <LocalRoot connected={connected} />
    </I18nProvider>
  )
  if (connected) startFirstRun()
}
