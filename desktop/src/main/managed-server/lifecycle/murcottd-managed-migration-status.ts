import {
  isRetainedMurcottdMigrationSourceCutover,
  type MurcottdMigrationSourceCutover
} from '../../../shared/murcottd-migration/murcottd-migration-source-cutover'
import {
  getMurcottdSshDeployment,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import { listMurcottdMigrationSourceCutovers } from '../../persistence/migrating-murcottd-catalog/cutover-journals/murcottd-migration-cutover-journal'

type MurcottdManagedPendingMigration = {
  migrationId: string
  environmentId: string
  name: string
  sshTargetId: string
  phase: MurcottdMigrationSourceCutover['phase']
  startedAt: string
}

/** Unreadable journals must not look like absent migrations. */
export function listPendingManagedMurcottdMigrations(
  userDataPath: string
): MurcottdManagedPendingMigration[] {
  return (
    listMurcottdMigrationSourceCutovers(userDataPath)
      // Committed/retained journals preserve downgrade recovery, not pending migration work.
      .filter(
        (cutover) =>
          cutover.phase !== 'source-retired' && !isRetainedMurcottdMigrationSourceCutover(cutover)
      )
      .map((cutover) => ({
        migrationId: cutover.migrationId,
        environmentId: cutover.destinationEnvironmentId,
        name: cutover.destinationName,
        sshTargetId: cutover.sshTargetId,
        phase: cutover.phase,
        startedAt: cutover.startedAt
      }))
  )
}

export function findIncompleteManagedMurcottdMigration(
  userDataPath: string,
  environmentId: string
): MurcottdManagedPendingMigration | null {
  return (
    listPendingManagedMurcottdMigrations(userDataPath).find(
      (migration) => migration.environmentId === environmentId
    ) ?? null
  )
}

export function environmentMatchesManagedMurcottdCutover(
  environment: KnownRuntimeEnvironment,
  cutover: MurcottdMigrationSourceCutover
): boolean {
  const deployment = getMurcottdSshDeployment(environment)
  return (
    environment.id === cutover.destinationEnvironmentId &&
    environment.name === cutover.destinationName &&
    deployment?.sshTargetId === cutover.sshTargetId &&
    deployment.sshTargetGeneration === cutover.sshTargetGeneration
  )
}
