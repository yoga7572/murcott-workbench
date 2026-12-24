// Whether a bot's Murcott Cloud features wait on this window's Murcott sign-in.
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotHostConnectorStatus } from '@/lib/bot-catalog'
import { murcottCloudNeedsSignIn } from '../../../../shared/bots/host-murcott-sign-in'
import type { MurcottProfileAuthStatus } from '../../../../shared/murcott-profiles/murcott-profiles'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

function signedOut(status: MurcottProfileAuthStatus | null): boolean {
  return status?.state === 'local' || status?.state === 'reconnect-required'
}

/** `useMurcottCloudSignedOut` for code outside React. */
export function readMurcottCloudSignedOut(
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): boolean {
  return (
    hostId === LOCAL_EXECUTION_HOST_ID && signedOut(useAppStore.getState().murcottProfileAuthStatus)
  )
}

/**
 * Whether Murcott Cloud features of `hostId`'s bots wait on this window's sign-in. Only this computer's:
 * Sign in here signs in this desktop, never a paired server.
 */
export function useMurcottCloudSignedOut(
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): boolean {
  return useAppStoreKey(
    'murcottProfileAuthStatus',
    (murcottProfileAuthStatus) =>
      hostId === LOCAL_EXECUTION_HOST_ID && signedOut(murcottProfileAuthStatus)
  )
}

/**
 * Whether this computer's bots wait on its Murcott sign-in: signed out, or signed in with a sign-in Murcott
 * Cloud refuses (its bots.list connector status), which only signing in again fixes.
 */
export function useMurcottCloudNeedsSignIn(): boolean {
  const signedOut = useMurcottCloudSignedOut(LOCAL_EXECUTION_HOST_ID)
  const connector = useBotHostConnectorStatus(LOCAL_EXECUTION_HOST_ID)
  return signedOut || murcottCloudNeedsSignIn(connector)
}
