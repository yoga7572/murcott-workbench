import type { ManagedMurcottdPreloadApi } from '../../../../../preload/api/runtime/managed-murcottd-api'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

/** Web fallback stubs cannot manage SSH hosts. */
export function getManagedMurcottdApi(): ManagedMurcottdPreloadApi | undefined {
  return isWebClientLocation() ? undefined : window.api.runtimeEnvironments.managedMurcottd
}
