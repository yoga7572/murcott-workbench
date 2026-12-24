import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import type { WslMurcottdHostTarget } from './wsl-murcottd-host-target'

const WSL_MURCOTTD_ENVIRONMENT_ID_PREFIX = 'wsl:'

/** Every registered WSL host's environment id. */
export function defaultWslMurcottdEnvironmentId(distro: string): string {
  return `${WSL_MURCOTTD_ENVIRONMENT_ID_PREFIX}${wslDistroHolderKey(distro)}`
}

/** Synchronous, for callers that only hold an environment id. */
export function isWslMurcottdEnvironmentId(environmentId: string): boolean {
  return environmentId.startsWith(WSL_MURCOTTD_ENVIRONMENT_ID_PREFIX)
}

/** The deploy target for a distro; an explicit environment id or label wins. */
export function wslMurcottdHostTarget(
  distro: string,
  options: { environmentId?: string; label?: string }
): WslMurcottdHostTarget {
  return {
    kind: 'wsl',
    id: options.environmentId ?? defaultWslMurcottdEnvironmentId(distro),
    distro,
    label: options.label ?? distro
  }
}
