/** Journal durably before mutation so interrupted deploys can finish or recover. Release the fence only once the host is provably settled on one slot. */
import { describeMurcottdLaunchCheck, MurcottdLaunchBlockedError } from './murcottd-launch-blocked'
import { murcottdRemoteBaseDir } from '../install/murcottd-remote-windows-node'
import { randomUUID } from 'node:crypto'
import type { MurcottdDeployOptions, MurcottdDeployResult } from '../install/murcottd-remote-deploy'
import { withActivatedVersion } from './murcottd-activation-record'
import {
  readMurcottdActivationRecord,
  writeMurcottdActivationRecord
} from './murcottd-activation-record-store'
import { launchAndJudgeMurcottdSlot } from './murcottd-candidate-launch-verdict'
import { recountLostInProcessCount } from './murcottd-update-plan'
import {
  asksCandidateForLiveDaemons,
  awaitsCandidateDaemonProbe,
  censusForLockedRecord,
  countedLockedRecord,
  murcottdUpdatePlanner,
  type MurcottdUpdatePlan
} from './murcottd-activation-census'
import { runFencedStop } from './murcottd-fenced-stop'
import { MURCOTTD_LOG_FILENAME } from '../install/murcottd-remote-host-support'
import {
  MURCOTTD_SNAPSHOT_SPACE_INSUFFICIENT_CODE,
  murcottdSnapshotRoomRefusal
} from '../host-state/murcottd-snapshot-room'
import { murcottdSnapshotDirName } from '../host-state/murcottd-state-snapshot'
import { captureMurcottdActivationSnapshot } from './murcottd-activation-snapshot-capture'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { computeLocalMurcottdBuildHash } from '../install/murcottd-local-build-hash'
import { preflightMurcottdCandidate } from './murcottd-candidate-preflight'
import type { MurcottdActivationLockControl } from './murcottd-activation-lock'
import type { MurcottdActivateTransaction } from './murcottd-activation-transaction'
import {
  createMurcottdActivationTransaction,
  withMurcottdActivationCandidateReady,
  withMurcottdActivationIncumbentStopped,
  withMurcottdActivationSnapshot
} from './murcottd-activation-transaction-transitions'
import { writeMurcottdActivationTransaction } from './murcottd-activation-transaction-store'
import {
  execMurcottdRemoteOr,
  withoutAbortSignal
} from '../install/murcottd-remote-runtime-control'
import {
  initialMurcottdActivationAdmissionCommand,
  parseInitialMurcottdActivationAdmission
} from './murcottd-initial-activation-admission'
import { murcottdSlotDir, type MurcottdSlotIdentity } from './murcottd-recovery-slot'
import {
  resolveTransactionIncumbent,
  restartAfterSnapshotFailure,
  restoreAfterRejectedCandidate,
  stopTransactionIncumbent
} from './murcottd-transaction-incumbent'
import { withMurcottdLogTail } from '../install/murcottd-remote-log-tail'
import { murcottdCandidateLaunchFailureCode } from '../../murcottd/diagnostics/murcottd-host-unavailable'
import { errorMessage } from '../../../shared/errors/error-message'

type Outcome = Extract<MurcottdDeployResult, { outcome: 'installed-not-activated' }>

export const MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE = 'murcottd_activation_policy_refused'

export async function activateInstalledMurcottd(
  options: MurcottdDeployOptions & { localMurcottdDir: string },
  fullVersion: string,
  remoteDir: string,
  lock: MurcottdActivationLockControl
): Promise<MurcottdDeployResult> {
  const now = options.now ?? ((): Date => new Date())
  const notActivated = (
    code: string,
    reason: string,
    extra: { startCheckFailed?: true; forceable?: true; liveTerminals?: number } = {}
  ): Outcome => ({ outcome: 'installed-not-activated', fullVersion, code, reason, ...extra })
  const deferred = (defer: Extract<MurcottdUpdatePlan, { action: 'defer' }>): Outcome =>
    notActivated(defer.code, defer.reason, {
      ...(defer.forceable ? { forceable: true as const } : {}),
      ...(defer.liveTerminals !== undefined ? { liveTerminals: defer.liveTerminals } : {})
    })
  const record = await readMurcottdActivationRecord(options)
  const planFor = murcottdUpdatePlanner(record, fullVersion, options.force)
  const census = censusForLockedRecord(options, record)
  let plan = planFor(census)
  if (plan.action === 'noop') {
    return { outcome: 'already-active', fullVersion }
  }
  const refusal = options.admitRecord?.(record, fullVersion)
  if (refusal) {
    return notActivated(MURCOTTD_ACTIVATION_POLICY_REFUSED_CODE, refusal)
  }
  // Read the candidate's identity before any stop: a bundle without the Node launcher
  // (e.g. a standalone Bun build) must refuse here, while the incumbent still serves.
  let candidateBuildHash: string
  try {
    candidateBuildHash = computeLocalMurcottdBuildHash(options.localMurcottdDir)
  } catch (error) {
    return notActivated(
      'murcottd_candidate_identity_unreadable',
      `The ${fullVersion} bundle at ${options.localMurcottdDir} has no readable launcher to prove ` +
        `which build a launch serves: ${errorMessage(error)} Nothing was stopped.`,
      { startCheckFailed: true }
    )
  }
  const asksCandidate = asksCandidateForLiveDaemons(census, options.force)
  if (plan.action === 'defer' && !awaitsCandidateDaemonProbe(census, plan, asksCandidate)) {
    return deferred(plan)
  }
  const preflight = await preflightMurcottdCandidate(
    { ...options, remoteInstallDir: remoteDir, fullVersion },
    asksCandidate
  )
  if ('failure' in preflight) {
    return notActivated(preflight.code, preflight.failure, { startCheckFailed: true })
  }
  const { hostDaemonProtocols } = preflight
  plan = planFor(census, hostDaemonProtocols)
  if (plan.action === 'defer') {
    return deferred(plan)
  }

  // Proven not running and unstartable (#52171): it is never relaunched here, so its hash is not needed.
  let leaveStopped = census.incumbentStopped === true
  let incumbent: MurcottdSlotIdentity | null = null
  if (record.active) {
    const resolved = await resolveTransactionIncumbent(options, record.active, leaveStopped)
    if ('unverified' in resolved) {
      return notActivated(
        'murcottd_incumbent_identity_unverifiable',
        `The active murcottd ${record.active} build identity could not be verified before ` +
          `stopping it: ${resolved.unverified} Nothing was stopped.`
      )
    }
    incumbent = resolved
  } else {
    const admission = parseInitialMurcottdActivationAdmission(
      await execMurcottdRemoteOr(
        options,
        initialMurcottdActivationAdmissionCommand(
          options.host,
          options.userDataDir,
          remoteDir,
          options.nodePath
        )
      )
    )
    if (admission.decision === 'defer') {
      return notActivated(admission.code, admission.reason)
    }
  }

  // Scan snapshot room before recount so slow scans cannot outdate stop admission.
  const roomless = await murcottdSnapshotRoomRefusal(options, record, fullVersion)
  if (roomless) {
    return notActivated(MURCOTTD_SNAPSHOT_SPACE_INSUFFICIENT_CODE, roomless)
  }

  const startedAt = now()
  let transaction: MurcottdActivateTransaction = createMurcottdActivationTransaction({
    transactionId: randomUUID(),
    candidateVersion: fullVersion,
    appVersion: options.appVersion,
    recordBefore: record,
    snapshotDirName: murcottdSnapshotDirName(fullVersion, startedAt.getTime()),
    now: startedAt
  })
  const beginMutating = (): void => {
    lock.retainOnError()
    // After mutation starts, cancellation would strand a stopped host; finish or roll back.
    options = withoutAbortSignal(options)
  }
  if (incumbent) {
    // Recount immediately before stop; the initial census may predate a long upload.
    const fenced = await runFencedStop({
      recountCensus: () =>
        countedLockedRecord(options, record)
          ? options.recountCensus()
          : Promise.reject(new Error('not the incumbent this update counted')),
      releaseIncumbentAdmission: options.releaseIncumbentAdmission,
      now: () => now().getTime(),
      refuse: (recounted) => {
        const plan =
          recountLostInProcessCount(census, recounted) ?? planFor(recounted, hostDaemonProtocols)
        return plan.action === 'defer' ? deferred(plan) : null
      },
      prepare: () => writeMurcottdActivationTransaction(options, transaction),
      stale: () =>
        notActivated(
          'murcottd_update_terminal_census_unavailable',
          'The terminal count went stale before the current server could be stopped, so nothing ' +
            'was stopped. Murcott will try the update again.'
        ),
      stop: () => {
        beginMutating()
        // A stop that signalled a live process proves the incumbent was serving after all.
        return stopTransactionIncumbent(
          options,
          incumbent,
          lock,
          () => {
            leaveStopped = false
          },
          remoteDir
        )
      },
      stopMayHaveBeenSent: (unstopped) => unstopped === null || unstopped.stopMayBeUnderway
    })
    if ('refused' in fenced) {
      return fenced.refused
    }
    if (fenced.stopped) {
      return notActivated(
        'murcottd_outgoing_stop_incomplete',
        `${fenced.stopped.reason} No snapshot was taken and the candidate was not started. Murcott ` +
          'requires matching runtime readiness before signaling an incumbent and confirmed exit ' +
          'before snapshotting.'
      )
    }
  } else {
    await writeMurcottdActivationTransaction(options, transaction)
    beginMutating()
  }
  transaction = withMurcottdActivationIncumbentStopped(transaction, now())
  await writeMurcottdActivationTransaction(options, transaction)

  const captured = await captureMurcottdActivationSnapshot(options, transaction, record)
  if (captured.state === 'failed') {
    const { reason } = captured
    const restarted = incumbent
      ? ` The incumbent was stopped before snapshotting; ${await restartAfterSnapshotFailure(options, incumbent, lock, leaveStopped)}`
      : ''
    throw new Error(
      `Could not snapshot ${options.userDataDir} before activating ${fullVersion}` +
        `${reason ? `: ${reason}` : ''}. Murcott's persisted state carries no schema version, so ` +
        'without a snapshot a rollback has no way back. Refusing to activate. Fix what stops ' +
        `the copy (often a full disk or quota on ${murcottdRemoteBaseDir(options.host, options.remoteHome)}), ` +
        `then reconnect.${restarted}`
    )
  }
  const { snapshot } = captured
  transaction = withMurcottdActivationSnapshot(transaction, captured.state, now())
  await writeMurcottdActivationTransaction(options, transaction)

  const { verdict, launchError, launchOwnership, launchSpawnedPid } =
    await launchAndJudgeMurcottdSlot(options, {
      remoteInstallDir: remoteDir,
      fullVersion,
      buildHash: candidateBuildHash
    })
  if (verdict.decision === 'reject') {
    const [code, reason] =
      launchError === undefined
        ? [verdict.code, verdict.reason]
        : [
            murcottdCandidateLaunchFailureCode(launchError),
            // A guard refusal says which check refused; its connect-again advice is for launches.
            launchError instanceof MurcottdLaunchBlockedError
              ? `The candidate did not start because ${describeMurcottdLaunchCheck(launchError.reason)} (launch check ${launchError.reason}).`
              : `The candidate failed while starting: ${errorMessage(launchError)}`
          ]
    const restored = await restoreAfterRejectedCandidate(options, lock, {
      launchedDir: murcottdSlotDir(options, transaction.candidateVersion),
      launchedVersion: transaction.candidateVersion,
      transactionStartedAt: transaction.startedAt,
      incumbent,
      restoreState: transaction.snapshot,
      leaveIncumbentStopped: leaveStopped,
      launchOwnership,
      launchSpawnedPid
    })
    const located =
      `${reason} Candidate stderr is at ` +
      `${joinRemotePath(options.host, remoteDir, MURCOTTD_LOG_FILENAME)}. ${restored}`
    return notActivated(code, await withMurcottdLogTail(options, remoteDir, located), {
      startCheckFailed: true
    })
  }

  const recordAfter = withActivatedVersion(record, fullVersion, snapshot, now(), options.appVersion)
  transaction = withMurcottdActivationCandidateReady(transaction, recordAfter, now())
  await writeMurcottdActivationTransaction(options, transaction)
  await writeMurcottdActivationRecord(options, recordAfter)
  return { outcome: 'installed-and-activated', fullVersion, verdict }
}
