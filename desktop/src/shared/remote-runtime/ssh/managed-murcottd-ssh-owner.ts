import type { SshTarget, SshTargetOwner } from './ssh-types'

/** The runtime id phase-3 builds wrote into `owner` before the fence moved to `murcottdFence`. */
const LEGACY_MANAGED_MURCOTTD_RUNTIME_ID_PREFIX = 'managed-murcottd:'

/** The managed Murcott server this host serves, or null for a direct SSH host. */
export function getManagedMurcottdFenceEnvironmentId(
  target: Pick<SshTarget, 'murcottdFence'> | undefined
): string | null {
  return target?.murcottdFence?.environmentId || null
}

/** Managed hosts cannot serve direct relays unless older retained projects still require their previous relay. */
export function allowsDirectSshRelay(
  target: Pick<SshTarget, 'murcottdFence' | 'murcottdProvisioning'>
): boolean {
  if (target.murcottdProvisioning) {
    return false
  }
  return !target.murcottdFence || Boolean(target.murcottdFence.sourceChangedAt)
}

/** Every server id a managed-host claim names: its fence and any unfinished setup. */
export function getManagedMurcottdClaimEnvironmentIds(
  target: Pick<SshTarget, 'murcottdFence' | 'murcottdProvisioning'>
): string[] {
  return [target.murcottdFence?.environmentId, target.murcottdProvisioning?.requestId].filter(
    (id): id is string => id !== undefined
  )
}

/** Reads a legacy `owner` fence, only to migrate it to `murcottdFence` on load. */
export function getLegacyManagedMurcottdOwnerEnvironmentId(
  owner: SshTargetOwner | undefined
): string | null {
  if (!owner?.runtimeId.startsWith(LEGACY_MANAGED_MURCOTTD_RUNTIME_ID_PREFIX)) {
    return null
  }
  return owner.runtimeId.slice(LEGACY_MANAGED_MURCOTTD_RUNTIME_ID_PREFIX.length) || null
}

export function isEphemeralRuntimeSshOwner(owner: SshTargetOwner | undefined): boolean {
  return (
    owner?.type === 'on-demand-runtime' &&
    getLegacyManagedMurcottdOwnerEnvironmentId(owner) === null
  )
}

/** Every VM a recipe makes shares its label, so the runtime id keeps their server names unique. */
export function managedMurcottdServerName(target: Pick<SshTarget, 'label' | 'owner'>): string {
  const runtimeId = isEphemeralRuntimeSshOwner(target.owner) ? target.owner?.runtimeId : undefined
  return runtimeId ? `${target.label} VM ${runtimeId.slice(-8)}` : target.label
}

/** Refusal for a new desktop automation on a host whose managed Murcott server owns its automations. */
export function moveProjectToManagedHostFirst(host: string): string {
  return `Move this project to ${host} first.`
}
