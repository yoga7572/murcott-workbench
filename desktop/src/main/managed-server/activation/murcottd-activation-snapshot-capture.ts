/** Capture runs only after the incumbent's confirmed exit: a live SQLite WAL is not a backup boundary. */
import { execMurcottdStateMutationOr } from '../host-state/murcottd-state-mutation-exec'
import { murcottdSnapshotsRoot } from '../host-state/murcottd-snapshot-room'
import {
  captureMurcottdStateSnapshotCommand,
  parseMurcottdSnapshotCapture
} from '../host-state/murcottd-state-snapshot'
import { murcottdSnapshotFailureReason } from '../host-state/murcottd-state-snapshot-space'
import { murcottdRemoteBaseDir } from '../install/murcottd-remote-windows-node'
import type { MurcottdActivationRecord, MurcottdStateSnapshot } from './murcottd-activation-record'
import type { MurcottdActivateTransaction } from './murcottd-activation-transaction'
import { murcottdSnapshotPath } from './murcottd-incumbent-recovery'
import type { MurcottdSlotOptions } from './murcottd-recovery-slot'

export type MurcottdActivationSnapshotCapture =
  | { state: 'captured' | 'empty'; snapshot: MurcottdStateSnapshot | null }
  | { state: 'failed'; reason: string | null }

export async function captureMurcottdActivationSnapshot(
  options: MurcottdSlotOptions,
  transaction: Pick<MurcottdActivateTransaction, 'snapshot' | 'candidateVersion' | 'startedAt'>,
  recordBefore: MurcottdActivationRecord
): Promise<MurcottdActivationSnapshotCapture> {
  const { dirName } = transaction.snapshot
  const output = await execMurcottdStateMutationOr(
    options,
    captureMurcottdStateSnapshotCommand(
      options.host,
      options.userDataDir,
      murcottdSnapshotPath(options, dirName),
      murcottdRemoteBaseDir(options.host, options.remoteHome),
      {
        snapshotsRoot: murcottdSnapshotsRoot(options),
        keep: [dirName, ...(recordBefore.snapshot ? [recordBefore.snapshot.dirName] : [])]
      }
    ),
    'FAILED'
  )
  const state = parseMurcottdSnapshotCapture(output)
  if (state === 'failed') {
    return { state, reason: murcottdSnapshotFailureReason(output) }
  }
  return {
    state,
    snapshot:
      state === 'captured'
        ? {
            dirName,
            takenBeforeVersion: transaction.candidateVersion,
            readableByVersion: recordBefore.active,
            takenAt: transaction.startedAt
          }
        : null
  }
}
