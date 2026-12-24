import { toast } from 'sonner'
import { useAppStore } from '../../store'
import { SIGN_IN_FAILED_TOAST_ID } from '../../store/slices/murcott-profiles/murcott-sign-in-failed-toast-id'
import { subscribeAppStoreKeys } from '../../store/use-app-store-keys'

export function registerMurcottProfileAuthIpcBridge(unsubs: (() => void)[]): void {
  const api = window.api.murcottProfiles
  let wasConnected = useAppStore.getState().murcottProfileAuthStatus?.state === 'connected'
  unsubs.push(
    subscribeAppStoreKeys(['murcottProfileAuthStatus'], () => {
      const connected = useAppStore.getState().murcottProfileAuthStatus?.state === 'connected'
      // Why: the failed sign-in toast has no timeout, so any route that signs in must clear it.
      if (connected && !wasConnected) {
        toast.dismiss(SIGN_IN_FAILED_TOAST_ID)
      }
      wasConnected = connected
    })
  )
  if (typeof api?.onAuthStatusChanged === 'function') {
    unsubs.push(
      api.onAuthStatusChanged(() => {
        void useAppStore.getState().fetchMurcottProfileAuthStatus()
      })
    )
  }
  if (typeof api?.onSignInProgressChanged === 'function') {
    // Why: a sign-in can already be in flight when this window loads; a later event or teardown wins.
    let ignoreSnapshot = false
    const unsubscribe = api.onSignInProgressChanged((progress) => {
      ignoreSnapshot = true
      useAppStore.setState({ murcottProfileSignInProgress: progress })
    })
    unsubs.push(() => {
      ignoreSnapshot = true
      unsubscribe()
    })
    void Promise.resolve()
      .then(() => api.signInProgress())
      .then((progress) => {
        if (!ignoreSnapshot) {
          useAppStore.setState({ murcottProfileSignInProgress: progress ?? null })
        }
      })
      .catch(() => {})
  }
}
