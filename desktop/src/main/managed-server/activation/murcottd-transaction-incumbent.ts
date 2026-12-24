import type { MurcottdActivationLockControl } from './murcottd-activation-lock'
import type { MurcottdSnapshotVerdict } from './murcottd-activation-transaction'
import type { MurcottdCandidateProcess } from './murcottd-foreground-candidate-process'
import { murcottdStopFreedTheHost } from '../install/murcottd-remote-process-control'
import {
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import {
  MURCOTTD_PID_FILENAME,
  POSIX_NO_SUCH_PROCESS_CASE,
  posixProcessArgsShellFunction
} from '../install/murcottd-remote-host-support'
import {
  murcottdLivenessProbeCommand,
  murcottdLivenessProvenExited,
  parseMurcottdLiveness
} from '../install/murcottd-remote-launch'
import {
  posixSlotLivePidShellFunction,
  posixSlotServerArgsMatchShellFunction
} from '../install/murcottd-remote-pid-marker'
import {
  execMurcottdRemote,
  withoutAbortSignal,
  type MurcottdLaunchOwnership
} from '../install/murcottd-remote-runtime-control'
import {
  launchMurcottdSlot,
  murcottdSlotDir,
  resolveMurcottdSlotIdentity,
  slotProvenStopped,
  stopMurcottdSlot,
  MURCOTTD_SLOT_STOP_WAIT_SECONDS,
  type MurcottdSlotIdentity,
  type MurcottdSlotOptions
} from './murcottd-recovery-slot'
import {
  recoverMurcottdIncumbent,
  type MurcottdIncumbentRecoveryOptions
} from './murcottd-incumbent-recovery'
import { errorMessage } from '../../../shared/errors/error-message'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'

/** A stopped incumbent this update never relaunches needs no build hash; an unreadable one must not block it (#52171). */
export async function resolveTransactionIncumbent(
  options: MurcottdSlotOptions,
  version: string,
  leaveStopped: boolean
): Promise<MurcottdSlotIdentity | { unverified: string }> {
  try {
    return await resolveMurcottdSlotIdentity(options, version)
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return leaveStopped
      ? { version, remoteDir: murcottdSlotDir(options, version), buildHash: '' }
      : { unverified: errorMessage(error) }
  }
}

const LEFT_STOPPED = (version: string): string =>
  `murcottd ${version} was not running before this update and could not start, so it was left ` +
  'stopped. Murcott will try the update again.'

/** Return null on proven exit; otherwise retain the fence when a delivered stop may still change the host. */
export async function stopTransactionIncumbent(
  options: MurcottdSlotOptions,
  incumbent: MurcottdSlotIdentity,
  lock: MurcottdActivationLockControl,
  /** Called when the stop signalled a live process: that incumbent was serving and must be relaunched on rollback. */
  onSignalled?: () => void,
  /** The candidate slot, whose runtime can read owner records if the incumbent's broke. */
  candidateDir?: string
): Promise<{ reason: string; stopMayBeUnderway: boolean } | null> {
  const stopped = await stopMurcottdSlot(options, incumbent.remoteDir, false)
  if (stopped === 'stopped') {
    onSignalled?.()
  }
  if (murcottdStopFreedTheHost(stopped)) {
    return null
  }
  // No stop was sent: a slot that died before readiness (or exec) has no PID to agree with (#52171).
  if (
    (stopped === 'unknown' || stopped === 'no-pid') &&
    (await slotProvenStopped(options, incumbent.remoteDir, candidateDir ? [candidateDir] : []))
  ) {
    return null
  }
  // Only a stop that may have been delivered can still change the host; otherwise nothing happened.
  const stopMayBeUnderway = stopped === 'still-running' || stopped === 'unconfirmed'
  if (stopMayBeUnderway) {
    lock.retain()
  }
  return {
    reason:
      `Could not verify that murcottd ${incumbent.version} exited within ` +
      `${MURCOTTD_SLOT_STOP_WAIT_SECONDS}s (${stopped}).`,
    stopMayBeUnderway
  }
}

export async function restartAfterSnapshotFailure(
  options: MurcottdSlotOptions,
  incumbent: MurcottdSlotIdentity,
  lock: MurcottdActivationLockControl,
  /** The incumbent was proven not running and could not start before this update (#52171). */
  leaveStopped = false
): Promise<string> {
  if (leaveStopped) {
    // Nothing changed the state and nothing ran before; relaunching a known-failing slot would only retain the fence.
    lock.recovered()
    return LEFT_STOPPED(incumbent.version)
  }
  try {
    await launchMurcottdSlot(withoutAbortSignal(options), incumbent)
    lock.recovered()
    return `murcottd ${incumbent.version} was restarted and is serving again.`
  } catch (error) {
    lock.retain()
    return `restarting murcottd ${incumbent.version} failed: ${errorMessage(error)} This host requires recovery.`
  }
}

/** Restore changed state and incumbent only after both slots prove exit; refusal retains the fence. */
export async function putTransactionIncumbentBack(
  options: MurcottdIncumbentRecoveryOptions,
  lock: MurcottdActivationLockControl,
  input: {
    transactionStartedAt: string
    launchedVersion: string | null
    incumbent: MurcottdSlotIdentity | null
    restoreState: MurcottdSnapshotVerdict | null
    launchedFromState?: MurcottdSnapshotVerdict | null
    candidateProcess?: MurcottdCandidateProcess
  },
  /** False when the caller saw only its own child exit: the slots are then probed again. */
  slotsProvenExited = true
): Promise<string | null> {
  try {
    const recovery = await recoverMurcottdIncumbent(withoutAbortSignal(options), {
      ...input,
      slotsProvenExited
    })
    if (recovery.outcome === 'refused') {
      lock.retain()
      return recovery.reason
    }
    lock.recovered()
    return null
  } catch (error) {
    lock.retain()
    return `Restoring the previous version failed: ${errorMessage(error)} This host requires recovery.`
  }
}

/** Stop the rejected candidate before safely restoring incumbent state. */
export async function restoreAfterRejectedCandidate(
  options: MurcottdSlotOptions,
  lock: MurcottdActivationLockControl,
  input: {
    launchedDir: string
    launchedVersion: string
    transactionStartedAt: string
    incumbent: MurcottdSlotIdentity | null
    restoreState: MurcottdSnapshotVerdict | null
    launchedFromState?: MurcottdSnapshotVerdict | null
    /** See restartAfterSnapshotFailure: restore state, but do not relaunch an unstartable incumbent. */
    leaveIncumbentStopped?: boolean
    /** Distinguishes whether this attempt spawned, reused, or was blocked before spawning. */
    launchOwnership?: MurcottdLaunchOwnership
    /** Spawned POSIX PID so rejection cleanup never stops a later launch in the same slot. */
    launchSpawnedPid?: number | null
  }
): Promise<string> {
  const { launchedDir, leaveIncumbentStopped, launchOwnership, launchSpawnedPid, ...restore } =
    input
  if (launchOwnership === 'reused') {
    lock.retain()
    return (
      `murcottd ${input.launchedVersion} was already running before this launch attempt, so it was ` +
      'not stopped and nothing was restored over state it may own. This host requires recovery.'
    )
  }
  const blockedProbeCommand = isWindowsRemoteHost(options.host)
    ? murcottdLivenessProbeCommand(options.host, launchedDir)
    : (() => {
        const lockDir = quotePosixShell(
          joinRemotePath(options.host, launchedDir, '.murcottd-launch.lock.d')
        )
        const launcher = quotePosixShell(
          joinRemotePath(options.host, launchedDir, MURCOTTD_LAUNCHER_FILENAME)
        )
        const server = quotePosixShell(
          joinRemotePath(options.host, launchedDir, MURCOTTD_SERVER_ENTRY_FILENAME)
        )
        const standalone = quotePosixShell(
          joinRemotePath(options.host, launchedDir, MURCOTTD_STANDALONE_POSIX_EXECUTABLE)
        )
        const pidFile = quotePosixShell(
          joinRemotePath(options.host, launchedDir, MURCOTTD_PID_FILENAME)
        )
        const slotDir = quotePosixShell(launchedDir)
        // Require a UID-scoped slot-wide scan (safe under hidepid=1, without a self-matching subshell) plus PID marker check.
        return (
          `if [ -e ${lockDir} ]; then echo UNKNOWN; exit 0; fi; ` +
          `murcottd_ldir=${slotDir}; murcottd_pid=${pidFile}; murcottd_launcher=${launcher}; murcottd_server=${server}; murcottd_standalone=${standalone}; murcottd_legacy_rt=${quotePosixShell(options.nodePath ?? '')}; ` +
          `${posixProcessArgsShellFunction()} ` +
          `murcottd_pid_state() { murcottd_pe=$(LC_ALL=C kill -0 "$1" 2>&1) || { case "$murcottd_pe" in ${POSIX_NO_SUCH_PROCESS_CASE}) return 1;; *) return 2;; esac; }; murcottd_st=$(ps -o stat= -p "$1" 2>/dev/null) && [ -n "$murcottd_st" ] || murcottd_st=$(cat "/proc/$1/stat" 2>/dev/null) && murcottd_st=\${murcottd_st##*") "}; case "$murcottd_st" in Z*) return 1;; esac; return 0; }; ` +
          `${posixSlotServerArgsMatchShellFunction()} ${posixSlotLivePidShellFunction()} ` +
          'murcottd_slot_live_pid; case $? in 1) ;; 0) echo LIVE; exit 0 ;; *) echo UNKNOWN; exit 0 ;; esac; ' +
          'murcottd_bp=$(cat "$murcottd_pid" 2>/dev/null); ' +
          'case "$murcottd_bp" in "" | 0* | *[!0-9]* ) echo DEAD ;; * ) ' +
          'murcottd_pid_state "$murcottd_bp"; case $? in 1) echo DEAD ;; 0) murcottd_ma=$(murcottd_args "$murcottd_bp") && { murcottd_matches_args "$murcottd_ma" && echo LIVE || echo DEAD; } || echo UNKNOWN ;; *) echo UNKNOWN ;; esac ;; esac; ' +
          `if [ -e ${lockDir} ]; then echo UNKNOWN; fi`
        )
      })()
  const blockedSlotCleared = async (): Promise<string> => {
    const cleanOptions = withoutAbortSignal(options)
    const liveness = parseMurcottdLiveness(
      await execMurcottdRemote(cleanOptions, blockedProbeCommand)
    )
    if (!murcottdLivenessProvenExited(liveness)) {
      return liveness.toLowerCase()
    }
    const fallbackDirs = input.incumbent ? [input.incumbent.remoteDir] : []
    const cleared = await slotProvenStopped(cleanOptions, launchedDir, fallbackDirs)
    if (!cleared) {
      return 'data-root-held'
    }
    const finalLiveness = parseMurcottdLiveness(
      await execMurcottdRemote(cleanOptions, blockedProbeCommand)
    )
    return murcottdLivenessProvenExited(finalLiveness)
      ? 'already-exited'
      : finalLiveness.toLowerCase()
  }
  const canStopVerifiedCandidate =
    launchOwnership === 'launched' &&
    (isWindowsRemoteHost(options.host) || launchSpawnedPid != null)
  const rawStopped = !canStopVerifiedCandidate
    ? await blockedSlotCleared().catch((error: unknown) => `unverifiable: ${errorMessage(error)}`)
    : await stopMurcottdSlot(
        withoutAbortSignal(options),
        launchedDir,
        true,
        launchSpawnedPid ?? undefined
      ).catch((error: unknown) => `unverifiable: ${errorMessage(error)}`)
  const stopped =
    canStopVerifiedCandidate &&
    (rawStopped === 'stopped' || rawStopped === 'no-pid' || rawStopped === 'already-exited')
      ? await blockedSlotCleared().catch((error: unknown) => `unverifiable: ${errorMessage(error)}`)
      : rawStopped
  if (stopped !== 'stopped' && stopped !== 'already-exited') {
    lock.retain()
    return (
      `murcottd ${input.launchedVersion} could not be confirmed stopped (${stopped}), so nothing ` +
      'was restored over state it may still own. This host requires recovery.'
    )
  }
  const failure = await putTransactionIncumbentBack(
    leaveIncumbentStopped ? { ...options, skipIncumbentLaunch: true } : options,
    lock,
    restore
  )
  return (
    failure ??
    (input.incumbent && leaveIncumbentStopped
      ? LEFT_STOPPED(input.incumbent.version)
      : input.incumbent
        ? `murcottd ${input.incumbent.version} was restarted and is serving again.`
        : 'No previous version was active, so this host is now serving nothing.')
  )
}
