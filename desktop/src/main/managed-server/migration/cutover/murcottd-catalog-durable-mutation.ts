import type { MurcottdMigrationCatalogState } from '../../../../shared/murcottd-migration/murcottd-migration-manifest'

export async function resolveDurableMurcottdCatalogMutation(
  mutate: () => Promise<MurcottdMigrationCatalogState>,
  read: () => Promise<MurcottdMigrationCatalogState>,
  accepted: (state: MurcottdMigrationCatalogState) => boolean
) {
  try {
    return await mutate()
  } catch (mutationError) {
    let observed: MurcottdMigrationCatalogState
    try {
      observed = await read()
    } catch {
      throw mutationError
    }
    if (!accepted(observed)) {
      throw mutationError
    }
  }
  // State reads may reflect unflushed mutations; an idempotent acknowledgment proves durability.
  return mutate()
}
