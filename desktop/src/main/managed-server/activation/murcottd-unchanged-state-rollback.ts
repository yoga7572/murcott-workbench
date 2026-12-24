/** Unchanged state makes restoring the snapshot a no-op, so rollback is one atomic record write. Any doubt keeps record and snapshot. */
import { execMurcottdRemote } from '../install/murcottd-remote-runtime-control'
import { murcottdRemoteBaseDir } from '../install/murcottd-remote-windows-node'
import {
  compareMurcottdStateSnapshotCommand,
  murcottdSnapshotIsUnchanged
} from '../host-state/murcottd-state-snapshot'
import { MURCOTTD_RECOVERY_CHANGED_STATE_CODE } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { errorMessage } from '../../../shared/errors/error-message'
import { withMurcottdActivationLock } from './murcottd-activation-lock'
import { withRolledBackVersion, type MurcottdActivationRecord } from './murcottd-activation-record'
import {
  readMurcottdActivationRecordStrict,
  writeMurcottdActivationRecord
} from './murcottd-activation-record-store'
import { readMurcottdActivationTransaction } from './murcottd-activation-transaction-store'
import {
  initialMurcottdActivationAdmissionCommand,
  parseInitialMurcottdActivationAdmission
} from './murcottd-initial-activation-admission'
import { murcottdSnapshotPath } from './murcottd-incumbent-recovery'
import type { MurcottdSlotOptions } from './murcottd-recovery-slot'

export type MurcottdUnchangedStateRollback =
  | { outcome: 'rolled-back'; record: MurcottdActivationRecord }
  /** `retry` marks a refusal another run or a later boot may clear by itself. */
  | { outcome: 'refused'; code: string; retry: boolean; reason: string }

export async function rollBackUnchangedMurcottdActivation(
  options: MurcottdSlotOptions,
  input: {
    /** The unusable active slot; a record that moved on is not this caller's to roll back. */
    activeVersion: string
    /** Proves the exact predecessor and names a slot dir whose runtime can run the owner probe. */
    provePredecessor: (
      record: MurcottdActivationRecord
    ) => Promise<{ runtimeDir: string } | { refusal: string }>
    now?: () => Date
  }
): Promise<MurcottdUnchangedStateRollback> {
  const refuse = (code: string, reason: string, retry = false): MurcottdUnchangedStateRollback => ({
    outcome: 'refused',
    code,
    retry,
    reason
  })
  try {
    return await withMurcottdActivationLock<MurcottdUnchangedStateRollback>(
      options,
      async () => {
        if (await readMurcottdActivationTransaction(options)) {
          return refuse(
            'murcottd_boot_rollback_transaction_pending',
            'An interrupted activation must be reconciled first.',
            true
          )
        }
        const record = await readMurcottdActivationRecordStrict(options)
        if (record.active !== input.activeVersion) {
          return refuse(
            'murcottd_boot_rollback_record_changed',
            'Another run changed the activation record.',
            true
          )
        }
        if (!record.snapshot) {
          return refuse(
            'murcottd_boot_rollback_snapshot_missing',
            'The activation record names no pre-activation snapshot.'
          )
        }
        const predecessor = await input.provePredecessor(record)
        if ('refusal' in predecessor) {
          return refuse('murcottd_boot_rollback_no_safe_predecessor', predecessor.refusal)
        }
        const owner = parseInitialMurcottdActivationAdmission(
          await execMurcottdRemote(
            options,
            initialMurcottdActivationAdmissionCommand(
              options.host,
              options.userDataDir,
              predecessor.runtimeDir,
              options.nodePath
            )
          )
        )
        if (owner.decision !== 'proceed') {
          return refuse(owner.code, owner.reason, true)
        }
        const snapshotDir = murcottdSnapshotPath(options, record.snapshot.dirName)
        const comparison = await execMurcottdRemote(
          options,
          compareMurcottdStateSnapshotCommand(
            options.host,
            options.userDataDir,
            snapshotDir,
            murcottdRemoteBaseDir(options.host, options.remoteHome)
          )
        ).catch(() => '')
        if (!murcottdSnapshotIsUnchanged(comparison)) {
          return refuse(
            MURCOTTD_RECOVERY_CHANGED_STATE_CODE,
            `Profile state changed since the snapshot at ${snapshotDir} (or the comparison ` +
              'could not be made), so the previous build was not started against it. The ' +
              'snapshot is retained.'
          )
        }
        const rolledBack = withRolledBackVersion(record, (input.now ?? (() => new Date()))())
        await writeMurcottdActivationRecord(options, rolledBack)
        return { outcome: 'rolled-back', record: rolledBack }
      },
      () =>
        refuse('murcottd_boot_rollback_fence_held', 'Another run holds the activation fence.', true)
    )
  } catch (error) {
    return refuse(
      'murcottd_boot_rollback_unverifiable',
      `The rollback preconditions could not be verified: ${errorMessage(error)}`
    )
  }
}
