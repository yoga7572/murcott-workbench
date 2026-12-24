import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { WslMurcottdHostTarget } from '../../wsl/murcottd/wsl-murcottd-host-target'
import type { RemoteInstallTransport } from './remote-install-transport'
import type { MurcottdLaunchDetach } from './murcottd-remote-launch'

/** Host target for in-place local Linux murcottd management without SSH or WSL. */
export type LocalMurcottdHostTarget = {
  readonly kind: 'local'
  readonly id: string
  readonly label: string
}

/** Only id/label have the same meaning across host kinds. */
export type MurcottdHostTarget = SshTarget | WslMurcottdHostTarget | LocalMurcottdHostTarget

export function isWslMurcottdHostTarget(
  target: MurcottdHostTarget
): target is WslMurcottdHostTarget {
  return 'kind' in target && target.kind === 'wsl'
}

export function isLocalMurcottdHostTarget(
  target: MurcottdHostTarget
): target is LocalMurcottdHostTarget {
  return 'kind' in target && target.kind === 'local'
}

export function isSshMurcottdHostTarget(target: MurcottdHostTarget): target is SshTarget {
  return !isWslMurcottdHostTarget(target) && !isLocalMurcottdHostTarget(target)
}

export type MurcottdHostTransport = RemoteInstallTransport & {
  readonly cleanupTransport?: MurcottdHostTransport
  /** Verify bytes in a new private payload. The caller owns publication and cleanup. */
  readonly uploadPrivatePayload?: (
    source: string,
    destination: string,
    signal?: AbortSignal
  ) => Promise<void>
  getTarget(): MurcottdHostTarget
  /** Absent on SSH, which detaches with nohup. */
  readonly murcottdLaunchDetach?: MurcottdLaunchDetach
  /** Pass client-only host facts at launch; SSH adds none. */
  readonly murcottdLaunchEnv?: (
    launch: MurcottdLaunchEnvRequest
  ) => Promise<readonly MurcottdLaunchEnvEntry[]>
  /** The same host with `signal` also cancelling every command; its cleanup transport stays uncancelled. */
  readonly withOperationSignal?: (signal: AbortSignal) => MurcottdHostTransport
  /** POSIX transport whose every host command first runs the fence statement. */
  readonly withCommandFence?: (fence: string) => MurcottdHostTransport
  /** True when exec channels forward an SSH agent over a persistent SSH session (ssh2 or ControlMaster). */
  readonly hasPersistentAgentForwarding?: () => boolean
  /** True once the underlying SSH session has been permanently disposed. */
  readonly isDisposed?: () => boolean
  /** Current SSH connection status when backed by an SshConnection. */
  readonly getState?: () => { status: string }
}

/** The slot being launched; entries only its own build understands must check the version. */
export type MurcottdLaunchEnvRequest = { readonly fullVersion: string }

/** `keep-existing` applies the value only when the launching shell has none, so a user's own setting wins. */
export type MurcottdLaunchEnvEntry = readonly [name: string, value: string, mode?: 'keep-existing']
