/** Managed launches alone enable idle exit and name the activation fence that keeps updates/rollbacks alive.
 * Dependency-free so the murcottd launcher can read it. */
export const MURCOTTD_MANAGED_ACTIVATION_ROOT_ENV = 'MURCOTT_MURCOTTD_MANAGED_ACTIVATION_ROOT'

/** Host login env naming a machine's own managed-server data on a shared home; clones copy /etc/machine-id. */
export const MURCOTT_MACHINE_NAME_ENV = 'MURCOTT_MACHINE_NAME'
