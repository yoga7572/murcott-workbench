import {
  redactRuntimeEnvironment,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'

import type { MurcottdManagedRollbackResult } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { probeActiveMurcottdReadiness } from '../activation/murcottd-active-readiness'
import { CURRENT_MURCOTTD_DAEMON_PROTOCOL } from '../activation/murcottd-daemon-protocol-crossing'
import {
  managedMurcottdInstallDir,
  managedMurcottdSlot,
  resolveLinkedMurcottdContext
} from './murcottd-managed-runtime-context'

import { readRemoteMurcottdBuildHash } from '../install/murcottd-remote-build-hash'
import { rollbackMurcottd } from '../install/murcottd-remote-rollback'
import { collectManagedTerminalCensus } from './murcottd-terminal-census-client'
import { updateTerminalCounts } from '../activation/murcottd-fenced-stop'
import { rollbackLiveChatRefusal } from './murcottd-rollback-admission'
import { findIncompleteManagedMurcottdMigration } from './murcottd-managed-migration-status'
import { latestMurcottdMigrationInto } from '../../persistence/migrating-murcottd-catalog/cutover-journals/murcottd-migration-rollback-mark'
import { refreshMaintainedMurcottdPairing } from './murcottd-maintenance-pairing-refresh'

import {
  type LifecycleArgs,
  withManagedMurcottdLifecycle,
  followLaunchedServerPort
} from './murcottd-managed-lifecycle'

export async function rollbackManagedMurcottdEnvironment(
  userDataPath: string,
  args: LifecycleArgs
): Promise<MurcottdManagedRollbackResult> {
  return await withManagedMurcottdLifecycle(
    userDataPath,
    args.selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedMurcottdContext(environment, deployment, args.signal)
      const record = context.activationRecord
      const target = record.previous
      if (!target) {
        return {
          outcome: 'refused',
          code: 'murcottd_rollback_no_target',
          reason: 'This server has no previous version to roll back to.'
        }
      }
      const crossing = migrationRollbackRefusal(userDataPath, environment, record.activatedAt)
      if (crossing) {
        return crossing
      }
      const slot = managedMurcottdSlot(context, deployment.remotePort, args.signal)
      const targetDir = managedMurcottdInstallDir(context, target)
      const { countFirst, ...recount } = updateTerminalCounts((options) =>
        collectManagedTerminalCensus(userDataPath, environment, record, undefined, options)
      )
      // Recount under lock before rollback stop; this initial census closes no admission.
      const census = await countFirst()
      const chats = rollbackLiveChatRefusal(census)
      if (chats) {
        return chats
      }
      // Require idle because this client cannot prove the older build's daemon protocol attaches to live terminals.
      if (census.liveSessions !== 0) {
        return {
          outcome: 'refused',
          code:
            census.liveSessions === null
              ? 'murcottd_rollback_census_unavailable'
              : 'murcottd_rollback_terminals_running',
          reason:
            census.liveSessions === null
              ? 'The server could not count its terminals and kept chats. Retry when it answers.'
              : 'Close any terminals or kept chats on this server before rolling it back.'
        }
      }
      const targetBuildHash = await readRemoteMurcottdBuildHash(slot, targetDir)
      const result = await rollbackMurcottd({
        ...slot,
        record,
        census,
        ...recount,
        targetBuildHash,
        targetDaemonProtocol: CURRENT_MURCOTTD_DAEMON_PROTOCOL
      })
      if (result.outcome !== 'rolled-back') {
        return result
      }
      const readiness = await probeActiveMurcottdReadiness(
        { ...slot, remoteInstallDir: targetDir },
        { buildHash: targetBuildHash, fullVersion: result.target }
      )
      const updated = await refreshMaintainedMurcottdPairing(
        userDataPath,
        environment.id,
        readiness
      )
      await followLaunchedServerPort(userDataPath, environment.id)
      return {
        outcome: 'rolled-back',
        environment: redactRuntimeEnvironment(updated),
        activeVersion: result.target,
        discarded: result.discarded
      }
    }
  )
}

/** A post-activation migration is absent from the rollback snapshot; restoring it would discard imported state. */
function migrationRollbackRefusal(
  userDataPath: string,
  environment: KnownRuntimeEnvironment,
  activatedAt: string | null
): MurcottdManagedRollbackResult | null {
  if (findIncompleteManagedMurcottdMigration(userDataPath, environment.id)) {
    return {
      outcome: 'refused',
      code: 'murcottd_rollback_migration_in_progress',
      reason: 'A migration into this server is still running. Finish it before rolling back.'
    }
  }
  const migratedAt = latestMurcottdMigrationInto(userDataPath, environment)
  if (migratedAt && (activatedAt === null || Date.parse(activatedAt) < Date.parse(migratedAt))) {
    return {
      outcome: 'refused',
      code: 'murcottd_rollback_crosses_migration',
      reason:
        "The previous version's state predates the projects migrated onto this server; " +
        'rolling back would lose them. Deploy forward instead.'
    }
  }
  return null
}
