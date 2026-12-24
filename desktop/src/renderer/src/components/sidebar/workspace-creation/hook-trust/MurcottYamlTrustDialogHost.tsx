import { ModalBoundary } from '@/app-shell/root-surfaces/app-root-surface-boundaries'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const MurcottYamlTrustDialog = lazy(() => import('./MurcottYamlTrustDialog'))

/** Mounted at the app root so trust prompts work from Settings and toasts when the sidebar is unmounted. */
export function MurcottYamlTrustDialogHost(): React.JSX.Element | null {
  const open = useAppStoreKey(
    'activeModal',
    (activeModal) => activeModal === 'confirm-murcott-yaml-hooks'
  )
  return open ? (
    <ModalBoundary boundaryId="modal.murcott-yaml-trust" resetKey>
      <MurcottYamlTrustDialog />
    </ModalBoundary>
  ) : null
}
