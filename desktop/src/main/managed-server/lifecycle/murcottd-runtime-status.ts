import type { MurcottdManagedRuntimeStatus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { runTargetLifecycle } from '../../ipc/ssh/ssh-target-lifecycle-queue'
import type { MurcottdActivationTransaction } from '../activation/murcottd-activation-transaction'
import { readMurcottdActivationTransaction } from '../activation/murcottd-activation-transaction-store'
import {
  requireManagedMurcottdEnvironment,
  resolveLinkedMurcottdContext
} from './murcottd-managed-runtime-context'
import { currentManagedMurcottdUpdateDeferral } from './murcottd-managed-update-deferrals'
import { findIncompleteManagedMurcottdMigration } from './murcottd-managed-migration-status'
import { collectManagedTerminalCensus } from './murcottd-terminal-census-client'
import { UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { bundledManagedMurcottdVersion } from './murcottd-managed-auto-update'
import { availableManagedMurcottdUpdate } from './murcottd-managed-update-decision'

/** Read host records without repairing them. */
export async function getManagedMurcottdRuntimeStatus(
  userDataPath: string,
  selector: string,
  signal?: AbortSignal,
  options: { terminalCensus?: boolean } = {}
): Promise<MurcottdManagedRuntimeStatus> {
  const { environment, deployment } = await requireManagedMurcottdEnvironment(
    userDataPath,
    selector
  )
  const { status, record, serverTarget } = await runTargetLifecycle(
    deployment.sshTargetId,
    async () => {
      const context = await resolveLinkedMurcottdContext(environment, deployment, signal)
      const record = context.activationRecord
      const transaction = await readMurcottdActivationTransaction({
        conn: context.connection,
        host: context.host,
        remoteHome: context.remoteHome,
        signal
      })
      const status: MurcottdManagedRuntimeStatus = {
        environmentId: environment.id,
        sshTargetId: context.target.id,
        activeVersion: record.active,
        activeAppVersion: record.active ? (record.activeAppVersion ?? null) : null,
        previousVersion: record.previous,
        activatedAt: record.activatedAt,
        rollbackAvailable: Boolean(record.previous && record.snapshot),
        recovery: transaction ? managedRecoveryStatus(transaction) : null,
        terminals:
          options.terminalCensus === false
            ? UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
            : await collectManagedTerminalCensus(userDataPath, environment, record),
        migration: migrationStatus(userDataPath, environment.id),
        deferredUpdate: currentManagedMurcottdUpdateDeferral(environment.id, record)
      }
      return { status, record, serverTarget: context.serverTarget }
    }
  )
  // Outside the host queue: hashing the local template must not hold up host actions.
  // A local template fault hides only the offer, never the host's status.
  const candidateVersion = await bundledManagedMurcottdVersion(serverTarget).catch(() => null)
  return {
    ...status,
    availableUpdate: availableManagedMurcottdUpdate({
      record,
      candidateVersion,
      appVersion: getAppEnvironment().getVersion(),
      deferredCandidateVersion: status.deferredUpdate?.candidateVersion ?? null
    })
  }
}

function managedRecoveryStatus(
  transaction: MurcottdActivationTransaction
): NonNullable<MurcottdManagedRuntimeStatus['recovery']> {
  switch (transaction.operation) {
    case 'activate':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.candidateVersion,
        startedAt: transaction.startedAt
      }
    case 'rollback':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.targetVersion,
        startedAt: transaction.startedAt
      }
    case 'decommission':
      return {
        operation: transaction.operation,
        phase: transaction.phase,
        version: transaction.activeVersion,
        startedAt: transaction.startedAt
      }
  }
}

function migrationStatus(
  userDataPath: string,
  environmentId: string
): MurcottdManagedRuntimeStatus['migration'] {
  const migration = findIncompleteManagedMurcottdMigration(userDataPath, environmentId)
  return migration
    ? { migrationId: migration.migrationId, phase: migration.phase, startedAt: migration.startedAt }
    : null
}
