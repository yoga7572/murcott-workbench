import { MurcottdBindAddressError } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-bind-address'
import { MurcottdBundledRuntimeError } from '../runtime-launch/murcottd-bundled-runtime'
import { MurcottdInstanceLockError } from '../instance-lock/murcottd-data-root-privacy'
import { ProfileStateAccessError } from '../../persistence/profile-state/access/profile-state-access-error'
import { MURCOTTD_EXIT_CONFIGURATION } from './murcottd-configuration-exit'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../../shared/app-lifecycle/launch/single-instance-exit-code'
import { MURCOTTD_EXIT_TERMINALS_NOT_DURABLE } from '../../../shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { MurcottdTerminalsNotDurableError } from './murcottd-serve-supervision'

export const MURCOTTD_EXIT_FAILED = 1

export function resolveMurcottdExitCode(error: unknown): number {
  // Supervisors wait for an existing holder instead of abandoning the host.
  if (
    error instanceof MurcottdInstanceLockError &&
    error.code === 'murcottd_instance_lock_holder_unverifiable'
  ) {
    return SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE
  }
  if (error instanceof MurcottdTerminalsNotDurableError) {
    return MURCOTTD_EXIT_TERMINALS_NOT_DURABLE
  }
  return error instanceof MurcottdInstanceLockError ||
    error instanceof MurcottdBindAddressError ||
    error instanceof MurcottdBundledRuntimeError ||
    error instanceof ProfileStateAccessError
    ? MURCOTTD_EXIT_CONFIGURATION
    : MURCOTTD_EXIT_FAILED
}
