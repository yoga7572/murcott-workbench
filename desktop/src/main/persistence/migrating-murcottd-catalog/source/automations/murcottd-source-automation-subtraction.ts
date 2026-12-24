import { getAutomationRunRepoId } from '../../../../../shared/automations/history/automation-run-identity'
import type { MurcottdMigrationManifest } from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type { PersistedState } from '../../../../../shared/murcott-profiles/persisted-state-types'
import {
  createMurcottdMigrationSourceScope,
  murcottdMigrationOwnsRepoId
} from '../catalog/murcottd-source-scope'

/** Include rows a downgraded build added to moved projects. */
export function subtractMurcottdMigrationSourceAutomationState(
  state: PersistedState,
  manifest: MurcottdMigrationManifest
): void {
  const scope = createMurcottdMigrationSourceScope({
    source: manifest.source,
    catalog: manifest.payload,
    repos: state.repos
  })
  const automationIds = new Set([
    ...(manifest.payload.dormantState?.automations ?? []).map((entry) => entry.id),
    ...state.automations
      .filter(
        (entry) =>
          murcottdMigrationOwnsRepoId(scope, getAutomationRunRepoId(entry)) &&
          (entry.executionTargetType !== 'ssh' || entry.executionTargetId === scope.targetId)
      )
      .map((entry) => entry.id)
  ])
  const runIds = new Set((manifest.payload.dormantState?.automationRuns ?? []).map((run) => run.id))
  state.automations = state.automations.filter((entry) => !automationIds.has(entry.id))
  state.automationRuns = state.automationRuns.filter(
    (run) => !runIds.has(run.id) && !automationIds.has(run.automationId)
  )
}
