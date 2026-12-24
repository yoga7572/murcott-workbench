import type { MurcottdMigrationManifest } from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type { PersistedState } from '../../../../../shared/murcott-profiles/persisted-state-types'
import { subtractMurcottdSourceWorktreeMetadata } from '../worktrees/murcottd-source-worktree-metadata'
import { subtractMurcottdMigrationSourceAutomationState } from '../automations/murcottd-source-automation-subtraction'
import { subtractMurcottdMigrationSourceWorkspaceSession } from '../sessions/murcottd-source-workspace-session-subtraction'
import { subtractMurcottdMigrationClientState } from '../clients/murcottd-source-client-subtraction'

/** Mutate a delta-view copy only. */
export function subtractMurcottdMigrationSourceDormantState(
  state: PersistedState,
  manifest: MurcottdMigrationManifest
): void {
  // Include state a downgraded build added even when the manifest had none.
  subtractMurcottdSourceWorktreeMetadata(state, manifest)
  subtractMurcottdMigrationSourceAutomationState(state, manifest)
  const dormant = manifest.payload.dormantState
  if (!dormant) {
    return
  }
  dormant.worktreeLineage.forEach((entry) => delete state.worktreeLineageById[entry.sourceKey])
  dormant.workspaceLineage.forEach(
    (entry) => delete state.workspaceLineageByChildKey[entry.sourceKey]
  )
  for (const preset of dormant.sparsePresets) {
    const remaining = (state.sparsePresetsByRepo[preset.repoId] ?? []).filter(
      (entry) => entry.id !== preset.id
    )
    if (remaining.length > 0) {
      state.sparsePresetsByRepo[preset.repoId] = remaining
    } else {
      delete state.sparsePresetsByRepo[preset.repoId]
    }
  }
  for (const entry of dormant.retiredWorktreeNames) {
    delete state.retiredWorktreeNamesByRepo?.[entry.repoId]
  }
  subtractMurcottdMigrationSourceWorkspaceSession(state, manifest)
  subtractMurcottdMigrationClientState(state, manifest)
  // Retain snapshot files: the prior durable profile and rollback evidence can still reference them.
}
