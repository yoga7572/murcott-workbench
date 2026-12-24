// Retain journal and fence until one serving slot is proven; release removes both, while only recovery may take retained state over.
import { randomUUID } from 'node:crypto'
import {
  execMurcottdRemote,
  withoutAbortSignal,
  type MurcottdRemoteExecTarget
} from '../install/murcottd-remote-runtime-control'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { acquireInstallLock, RemoteInstallLockBusyError } from '../install/remote-install-lock'
import {
  orphanInstallLockCommand,
  probeInstallLockExistsCommand
} from '../install/remote-install-lock-commands'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  MURCOTTD_FENCE_OWNER_FILENAME,
  posixMurcottdFenceOwnedTest,
  runWithMurcottdFence,
  type MurcottdFence
} from './murcottd-activation-fence-scope'
import {
  murcottdRemoteBaseDir,
  murcottdWindowsHomeOpCommand
} from '../install/murcottd-remote-windows-node'
import { forgetHeldMurcottdFence, rememberHeldMurcottdFence } from './murcottd-held-fence-tokens'
import { exitedOwnLockProof } from './murcottd-exited-own-lock'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'
import {
  murcottdActivationFenceLockDir,
  murcottdActivationTransactionPath,
  murcottdActivationTransactionRoot
} from './murcottd-activation-transaction'
import {
  readMurcottdActivationTransaction,
  writeMurcottdActivationTransaction
} from './murcottd-activation-transaction-store'
import {
  clearMurcottdActivationFailure,
  noteMurcottdActivationFailure
} from './murcottd-activation-failure-note'

const MURCOTTD_ACTIVATION_MAX_READINESS_TIMEOUT_MS = 5 * 60_000

export type MurcottdActivationLockOptions = MurcottdRemoteExecTarget & { remoteHome: string }

export type MurcottdActivationLockControl = {
  /** Retain on throw once a journal describes possibly changed host state. */
  retainOnError(): void
  /** Retain on success too when serving-slot ownership remains unproven. */
  retain(): void
  /** Release even on later throw once the recorded slot is proven restored. */
  recovered(): void
}

/** Bound readiness below the stale-lock window so live waiters do not look abandoned. */
export function resolveMurcottdActivationReadinessTimeout(
  configured: number | undefined,
  fallback: number
): number {
  const timeout = configured ?? fallback
  if (
    !Number.isSafeInteger(timeout) ||
    timeout <= 0 ||
    timeout > MURCOTTD_ACTIVATION_MAX_READINESS_TIMEOUT_MS
  ) {
    throw new Error(
      `murcottd readiness timeout must be an integer from 1 to ${MURCOTTD_ACTIVATION_MAX_READINESS_TIMEOUT_MS}ms`
    )
  }
  return timeout
}

// Tolerate brief concurrent work without stalling the lifecycle queue for a full stale window.
const MURCOTTD_ACTIVATION_FENCE_WAIT_MS = 5_000

/** Report held after a brief wait; token identifies this generation for subsequent recovery proof. */
export async function withMurcottdActivationLock<T>(
  options: MurcottdActivationLockOptions,
  run: (control: MurcottdActivationLockControl) => Promise<T>,
  held: () => T | Promise<T>,
  token: string = randomUUID()
): Promise<T> {
  const lockRoot = murcottdActivationTransactionRoot(options.host, options.remoteHome)
  rememberHeldMurcottdFence(token)
  try {
    await acquireInstallLock(options.conn, lockRoot, options.host, {
      signal: options.signal,
      relayGcClaim: false,
      // Unresolved state ownership cannot become safe through age alone.
      allowStaleTakeover: false,
      waitTimeoutMs: MURCOTTD_ACTIVATION_FENCE_WAIT_MS,
      owner: { fileName: MURCOTTD_FENCE_OWNER_FILENAME, token }
    })
  } catch (error) {
    if (error instanceof RemoteInstallLockBusyError) {
      forgetHeldMurcottdFence(token)
      return await held()
    }
    throw error
  }
  const fence = activationFence(options, token)
  let retainOnError = false
  let retain = false
  try {
    const result = await runWithMurcottdFence(fence, () =>
      run({
        retainOnError: () => {
          retainOnError = true
        },
        retain: () => {
          retain = true
        },
        recovered: () => {
          retainOnError = false
        }
      })
    )
    await (retain ? orphanRetainedFence(options, fence) : releaseActivationFence(options, fence))
    // This run settled; an older failure no longer explains a busy fence.
    clearMurcottdActivationFailure(options)
    return result
  } catch (error) {
    // A fence this leaves behind reads as busy until it ages; recovery names this cause then.
    noteMurcottdActivationFailure(options, error)
    // Unconfirmed host work may still mutate state, so do not age its fence.
    if (!isUnconfirmedSshCommandTermination(error)) {
      await (
        retainOnError
          ? orphanRetainedFence(options, fence)
          : // Released: a fence still busy later is another run's, which this failure doesn't explain.
            releaseActivationFence(options, fence).then(() =>
              clearMurcottdActivationFailure(options)
            )
      ).catch((releaseError: unknown) => {
        console.warn(
          `[murcottd] Failed to release activation lock after an error: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`
        )
      })
    }
    throw error
  }
}

/** Recover stale, previous-boot or proven exited-own fences; a fresh live owner remains busy. */
export async function withStaleMurcottdActivationRecoveryLock<T>(
  options: MurcottdActivationLockOptions,
  run: (control: Pick<MurcottdActivationLockControl, 'retain'>) => Promise<T>
): Promise<T> {
  const lockRoot = murcottdActivationTransactionRoot(options.host, options.remoteHome)
  const token = randomUUID()
  rememberHeldMurcottdFence(token)
  // Takeover replaces the token so the predecessor can neither act nor release.
  await acquireInstallLock(options.conn, lockRoot, options.host, {
    signal: options.signal,
    relayGcClaim: false,
    allowStaleTakeover: true,
    waitTimeoutMs: 0,
    owner: { fileName: MURCOTTD_FENCE_OWNER_FILENAME, token },
    exitedOwner: exitedOwnLockProof(options, {
      baseDir: murcottdRemoteBaseDir(options.host, options.remoteHome),
      guardsStateMutation: true
    })
  }).catch((error: unknown) => {
    if (error instanceof RemoteInstallLockBusyError) {
      forgetHeldMurcottdFence(token)
    }
    throw error
  })
  const fence = activationFence(options, token)
  let retain = false
  let result: T
  try {
    result = await runWithMurcottdFence(fence, async () => {
      await adoptInterruptedJournal(options)
      return run({ retain: () => (retain = true) })
    })
  } catch (error) {
    // Failed recovery retains ownership fencing until one serving slot is proven.
    if (!isUnconfirmedSshCommandTermination(error)) {
      await orphanRetainedFence(options, fence).catch(() => undefined)
    }
    throw error
  }
  await (retain ? orphanRetainedFence(options, fence) : releaseActivationFence(options, fence))
  return result
}

/** Adopt the journal into this generation so release recognizes it as owned. */
async function adoptInterruptedJournal(options: MurcottdActivationLockOptions): Promise<void> {
  const journal = await readMurcottdActivationTransaction(options).catch(() => null)
  if (journal) {
    await writeMurcottdActivationTransaction(options, journal)
  }
}

function activationFence(options: MurcottdActivationLockOptions, token: string): MurcottdFence {
  return { lockDir: murcottdActivationFenceLockDir(options.host, options.remoteHome), token }
}

/** Age retained, finished work for immediate recovery; token guards prevent aging a successor's fence. */
async function orphanRetainedFence(
  options: MurcottdActivationLockOptions,
  fence: MurcottdFence
): Promise<void> {
  try {
    await runWithMurcottdFence(fence, () =>
      execMurcottdRemote(
        activationCleanupTarget(options),
        orphanInstallLockCommand(options.host, fence.lockDir)
      )
    )
    forgetHeldMurcottdFence(fence.token)
  } catch (error) {
    // Failed orphan marking keeps the fence held until its normal stale window expires.
    console.warn(
      `[murcottd] Could not mark a retained activation fence as ownerless: ${String(error)}`
    )
  }
}

/** Failed probes throw; unreadable must never mean unfenced. */
export async function murcottdActivationFenceExists(
  options: MurcottdActivationLockOptions
): Promise<boolean> {
  const lockDir = murcottdActivationFenceLockDir(options.host, options.remoteHome)
  const answer = (
    await execMurcottdRemote(options, probeInstallLockExistsCommand(options.host, lockDir))
  ).trim()
  if (answer !== 'LOCKED' && answer !== 'OPEN') {
    throw new Error('The activation fence probe returned no verifiable answer.')
  }
  return answer === 'LOCKED'
}

export function releaseMurcottdActivationFence(
  options: MurcottdActivationLockOptions,
  token: string
): Promise<void> {
  return releaseActivationFence(options, activationFence(options, token))
}

/** Remove only this generation: journal first, then rename the owned lock aside before deletion. */
async function releaseActivationFence(
  options: MurcottdActivationLockOptions,
  fence: MurcottdFence
): Promise<void> {
  const lockRoot = murcottdActivationTransactionRoot(options.host, options.remoteHome)
  const journal = murcottdActivationTransactionPath(options.host, options.remoteHome)
  // Cancellation must not prevent releasing a fence already proven unnecessary.
  const target = activationCleanupTarget(options)
  const command = isWindowsRemoteHost(options.host)
    ? murcottdWindowsHomeOpCommand(options.host, options.remoteHome, 'fence-release', [
        fence.lockDir,
        journal,
        fence.token
      ])
    : posixReleaseFenceCommand(fence, journal, lockRoot)
  const answer = (await execMurcottdRemote(target, command)).trim()
  forgetHeldMurcottdFence(fence.token)
  if (answer.endsWith('SUPERSEDED')) {
    console.warn(
      '[murcottd] A newer run had taken this activation fence over; it was left in place.'
    )
  }
}

function activationCleanupTarget(
  options: MurcottdActivationLockOptions
): MurcottdActivationLockOptions {
  return { ...withoutAbortSignal(options), conn: options.conn.cleanupTransport ?? options.conn }
}

/** Rename then check ownership, restoring foreign entries so stalled release cannot delete a successor's state. */
export function posixReleaseFenceCommand(
  fence: MurcottdFence,
  journal: string,
  lockRoot: string
): string {
  const lock = quotePosixShell(fence.lockDir)
  const journalPath = quotePosixShell(journal)
  const stamp = quotePosixShell(journalFenceStamp(fence.token))
  return [
    `${posixMurcottdFenceOwnedTest(fence)} || { echo SUPERSEDED; exit 0; };`,
    `ja=${journalPath}.release.$$;`,
    `if mv ${journalPath} "$ja" 2>/dev/null; then`,
    `grep -qF ${stamp} "$ja" || mv -n "$ja" ${journalPath} 2>/dev/null; rm -f "$ja"; fi;`,
    `la=${lock}.released.$$;`,
    `if mv ${lock} "$la" 2>/dev/null; then`,
    `if [ "$(cat "$la"/${MURCOTTD_FENCE_OWNER_FILENAME} 2>/dev/null)" = ${quotePosixShell(fence.token)} ]; then rm -rf "$la";`,
    `else mv -n "$la" ${lock} 2>/dev/null; fi; fi;`,
    `rmdir ${quotePosixShell(lockRoot)} 2>/dev/null; echo RELEASED`
  ].join(' ')
}

function journalFenceStamp(token: string): string {
  return `"fenceToken": ${JSON.stringify(token)}`
}
