/** Restore changed state only after proven slot exit and operator consent: a launched RPC server may have created terminals the stopped host cannot census, making the snapshot stale. Use the same rule for failure and crash recovery. */
import { execMurcottdStateMutation } from '../host-state/murcottd-state-mutation-exec'
import { murcottdRemoteBaseDir } from '../install/murcottd-remote-windows-node'
import type { ServeReadiness } from '../../server/serve-readiness'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'
import {
  MURCOTTD_STATE_SNAPSHOT_DIR,
  type MurcottdActivationRecord
} from './murcottd-activation-record'
import type { MurcottdSnapshotVerdict } from './murcottd-activation-transaction'
import type {
  MurcottdCandidateProcess,
  MurcottdCandidateStop
} from './murcottd-foreground-candidate-process'
import {
  clearMurcottdStateSnapshotMembersCommand,
  compareMurcottdStateSnapshotCommand,
  murcottdSnapshotIsUnchanged,
  parseMurcottdSnapshotRestore,
  restoreMurcottdStateSnapshotCommand
} from '../host-state/murcottd-state-snapshot'
import { execMurcottdRemote } from '../install/murcottd-remote-runtime-control'
import {
  dataRootOwnerAdmission,
  ensureMurcottdSlotServing,
  launchMurcottdSlot,
  quiesceInterruptedMurcottdSlot,
  type MurcottdSlotIdentity,
  type MurcottdSlotOptions
} from './murcottd-recovery-slot'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { MURCOTTD_RECOVERY_CHANGED_STATE_CODE } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'

export type MurcottdIncumbentRecoveryOptions = MurcottdSlotOptions & {
  /** The operator accepted restoring the snapshot over state a launched build changed. */
  acceptChangedState?: boolean
  /** A foreground supervisor starts the recovered slot itself. */
  skipIncumbentLaunch?: boolean
  /** The base tarball a standalone cutover started from (including a newer manual base over an older record); resolved only when an undo needs it. */
  fallbackIncumbent?: (
    recordBefore: MurcottdActivationRecord
  ) => Promise<MurcottdSlotIdentity | null>
  /** Stops the journaled foreground candidate, and only that process, before a transaction is reconciled. */
  stopForegroundCandidate?: (candidate: MurcottdCandidateProcess) => Promise<MurcottdCandidateStop>
  /** True only while that journaled foreground candidate is the last owner the state had: nothing but its start can have changed it. */
  changedOnlyByCandidate?: (candidate: MurcottdCandidateProcess) => Promise<boolean>
  /** Excludes every other reader and writer of the state while it is checked and replaced. */
  holdExclusiveState?: <T>(run: () => Promise<T>) => Promise<T>
}

type MurcottdIncumbentRecovery =
  | { outcome: 'restored'; readiness: ServeReadiness | null }
  | { outcome: 'refused'; verdict: 'live' | 'unverifiable'; code: string; reason: string }

export function murcottdSnapshotPath(options: MurcottdSlotOptions, dirName: string): string {
  return joinRemotePath(
    options.host,
    options.remoteHome,
    RELAY_REMOTE_DIR,
    MURCOTTD_STATE_SNAPSHOT_DIR,
    dirName
  )
}

/** Unverifiable steps throw so the caller retains the fence. */
export async function recoverMurcottdIncumbent(
  options: MurcottdIncumbentRecoveryOptions,
  input: {
    transactionStartedAt: string
    launchedVersion: string | null
    incumbent: MurcottdSlotIdentity | null
    restoreState: MurcottdSnapshotVerdict | null
    /** Rollback may restore a different snapshot from the launched slot's starting state. */
    launchedFromState?: MurcottdSnapshotVerdict | null
    /** This run itself proved both slots exited, so no fresh liveness probe is needed. */
    slotsProvenExited?: boolean
    candidateProcess?: MurcottdCandidateProcess
  }
): Promise<MurcottdIncumbentRecovery> {
  // With no state to check or replace there is nothing to exclude anyone from.
  const hold = (input.restoreState && options.holdExclusiveState) || ((run) => run())
  // The ownership probe and the replacement share one hold, so no owner can arrive between them.
  const refusal = await hold(async () => {
    const quiescence =
      input.slotsProvenExited || !input.restoreState
        ? 'exited'
        : await quiesceInterruptedMurcottdSlot(options, input.launchedVersion, input.incumbent)
    // With no incumbent there is no older reader to protect; the record names nothing to serve.
    if (quiescence === 'exited' && input.restoreState && input.incumbent) {
      // Slot PID files say nothing about a foreground server, so the profile's own owner records must be clear.
      const owner = options.holdExclusiveState
        ? await dataRootOwnerAdmission(options, input.incumbent.remoteDir)
        : null
      if (owner && owner.decision !== 'proceed') {
        return {
          outcome: 'refused',
          verdict: 'live',
          code: owner.code,
          reason: owner.reason
        } as const
      }
      const decision = input.launchedVersion
        ? await decideChangedStateRestore(
            options,
            input.launchedFromState ?? input.restoreState,
            input.candidateProcess
          )
        : 'restore'
      if (decision !== 'restore' && decision !== 'unchanged') {
        return decision
      }
      // A launched slot that left its starting state untouched still sits on a root to replace.
      if (decision === 'restore' || input.launchedFromState) {
        await restoreState(options, input.restoreState)
      }
    }
    return null
  })
  if (refusal) {
    return refusal
  }
  if (!input.incumbent || options.skipIncumbentLaunch) {
    return { outcome: 'restored', readiness: null }
  }
  return {
    outcome: 'restored',
    readiness: input.slotsProvenExited
      ? await launchMurcottdSlot(options, input.incumbent)
      : await ensureMurcottdSlotServing(options, input.incumbent)
  }
}

async function decideChangedStateRestore(
  options: MurcottdIncumbentRecoveryOptions,
  state: MurcottdSnapshotVerdict,
  candidate: MurcottdCandidateProcess | undefined
): Promise<'unchanged' | 'restore' | Extract<MurcottdIncumbentRecovery, { outcome: 'refused' }>> {
  if (state.state === 'captured') {
    const snapshotDir = murcottdSnapshotPath(options, state.dirName)
    // A lost read-only comparison can conservatively mean changed.
    const comparison = await execMurcottdRemote(
      options,
      compareMurcottdStateSnapshotCommand(
        options.host,
        options.userDataDir,
        snapshotDir,
        murcottdRemoteBaseDir(options.host, options.remoteHome)
      )
    ).catch(() => '')
    if (murcottdSnapshotIsUnchanged(comparison)) {
      return 'unchanged'
    }
  }
  // An uncommitted foreground candidate served nobody, so what it alone wrote needs no consent to discard.
  if (
    options.acceptChangedState ||
    (candidate && (await options.changedOnlyByCandidate?.(candidate)))
  ) {
    return 'restore'
  }
  const retained =
    state.state === 'captured' ? ` at ${murcottdSnapshotPath(options, state.dirName)}` : ''
  return {
    outcome: 'refused',
    verdict: 'unverifiable',
    code: MURCOTTD_RECOVERY_CHANGED_STATE_CODE,
    reason:
      'The launched build is stopped, but it changed profile state (or the change could not be ' +
      'checked), so the previous build was not restarted against it and this host serves ' +
      'nothing. Recover to restore the prelaunch snapshot' +
      `${retained} and restart the previous build; terminals the launched build started keep ` +
      'running but drop out of the restored state.'
  }
}

async function restoreState(
  options: MurcottdSlotOptions,
  state: MurcottdSnapshotVerdict
): Promise<void> {
  if (state.state === 'pending') {
    throw new Error('The interrupted transaction has no durable snapshot verdict.')
  }
  const command =
    state.state === 'captured'
      ? restoreMurcottdStateSnapshotCommand(
          options.host,
          options.userDataDir,
          murcottdSnapshotPath(options, state.dirName),
          murcottdRemoteBaseDir(options.host, options.remoteHome)
        )
      : clearMurcottdStateSnapshotMembersCommand(
          options.host,
          options.userDataDir,
          murcottdRemoteBaseDir(options.host, options.remoteHome)
        )
  const restored = parseMurcottdSnapshotRestore(await execMurcottdStateMutation(options, command))
  if (restored !== 'restored') {
    throw new Error(`The prelaunch state could not be restored (${restored}).`)
  }
}
