import type { PersistedState } from '../../../../shared/murcott-profiles/persisted-state-types'

import {
  type MurcottdMigrationDormantStatePayload,
  serializeMurcottdMigrationValue
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import { canonicalWorktreeIdentity } from '../../../../shared/worktree/identity'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { omitDefaultWorktreeMetaFields } from '../../../../shared/worktree/metadata/meta-persisted-defaults'

export function assertMurcottdDestinationCanonicalMetadata(
  state: PersistedState,
  entries: MurcottdMigrationDormantStatePayload['worktreeMeta']
): void {
  for (const { worktreeId, meta } of entries) {
    const alias = composeWorktreeHostIdentity('local', worktreeId)
    const identities = state.worktreeIdentityAliases?.[alias] ?? []
    const expectedKey = meta.instanceId
      ? canonicalWorktreeIdentity({
          worktreeId,
          executionHostId: 'local',
          instanceId: meta.instanceId
        })
      : undefined
    const candidates = new Set([
      ...identities,
      ...(expectedKey && state.worktreeMetaByIdentity?.[expectedKey] ? [expectedKey] : [])
    ])
    if (
      candidates.size > 1 ||
      [...candidates].some((key) => {
        const current = state.worktreeMetaByIdentity?.[key]
        return (
          !current ||
          key !== expectedKey ||
          serializeMurcottdMigrationValue(omitDefaultWorktreeMetaFields(current)) !==
            serializeMurcottdMigrationValue(omitDefaultWorktreeMetaFields(meta))
        )
      })
    ) {
      throw new Error(`murcottd_migration_dormant_id_conflict:worktree_meta:${worktreeId}`)
    }
  }
}
