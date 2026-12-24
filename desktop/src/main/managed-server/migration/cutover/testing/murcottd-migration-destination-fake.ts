import { vi, type Mock } from 'vitest'
import type {
  MurcottdMigrationCatalogState,
  MurcottdMigrationManifest
} from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import { parseMurcottdMigrationManifest } from '../../../../../shared/murcottd-migration/murcottd-migration-manifest-validation'
import { advertisedMurcottdMigrationDestinationCapabilities } from '../../../../murcottd/migration/murcottd-migration-destination-capabilities'
import { assertMurcottdMigrationManifestDigest } from '../../../../murcottd/migration/murcottd-migration-manifest-digest'
import type { Store } from '../../../../persistence/loading-store/store'
import type { MurcottdMigrationDestinationCatalog } from '../murcottd-migration-cutover-coordinator'

type Catalog = MurcottdMigrationDestinationCatalog

export type FakeMurcottdMigrationDestination = { commits: number } & {
  [Method in keyof Catalog]: Mock<Catalog[Method]>
}

/** Model idempotent stage and receipt-keyed commit with separate catalog state for each migration, including later deltas. */
export function fakeMurcottdMigrationDestination(): FakeMurcottdMigrationDestination {
  const states = new Map<string, 'absent' | 'staged' | 'committed'>()
  const stateOf = (manifest: Pick<MurcottdMigrationManifest, 'migrationId'>) =>
    states.get(manifest.migrationId) ?? 'absent'
  const view = (manifest: MurcottdMigrationManifest): MurcottdMigrationCatalogState => {
    const state = stateOf(manifest)
    const base = { migrationId: manifest.migrationId, manifestSha256: manifest.manifestSha256 }
    if (state === 'committed') {
      return {
        ...base,
        state,
        receipt: {
          version: 1,
          migrationId: manifest.migrationId,
          manifestSha256: manifest.manifestSha256,
          source: manifest.source,
          importedAt: '2026-10-01T00:00:00.000Z',
          repositoryIds: [],
          projectGroupIds: [],
          folderWorkspaceIds: []
        }
      }
    }
    return state === 'staged'
      ? { ...base, state, stagedAt: '2026-10-01T00:00:00.000Z', snapshotUploads: [] }
      : { ...base, state }
  }
  const destination: FakeMurcottdMigrationDestination = {
    commits: 0,
    readState: vi.fn<Catalog['readState']>(async (manifest: MurcottdMigrationManifest) =>
      view(manifest)
    ),
    stage: vi.fn<Catalog['stage']>(async (manifest: MurcottdMigrationManifest) => {
      if (stateOf(manifest) === 'absent') {
        states.set(manifest.migrationId, 'staged')
      }
      return view(manifest)
    }),
    commit: vi.fn<Catalog['commit']>(async (manifest: MurcottdMigrationManifest) => {
      if (stateOf(manifest) === 'staged') {
        states.set(manifest.migrationId, 'committed')
        destination.commits += 1
      }
      return view(manifest)
    }),
    abort: vi.fn<Catalog['abort']>(async (manifest: MurcottdMigrationManifest) => {
      const aborted = stateOf(manifest) === 'staged'
      if (aborted) {
        states.set(manifest.migrationId, 'absent')
      }
      return { ...view(manifest), aborted, ...(aborted ? {} : { durableAbsent: true as const }) }
    }),
    abortByReference: vi.fn<Catalog['abortByReference']>(async (manifest) => {
      const identity = {
        migrationId: manifest.migrationId,
        manifestSha256: manifest.manifestSha256
      }
      if (stateOf(manifest) === 'committed') {
        return { ...identity, state: 'committed', aborted: false }
      }
      const aborted = stateOf(manifest) === 'staged'
      states.delete(manifest.migrationId)
      return { ...identity, state: 'absent', aborted, durableAbsent: true }
    }),
    stageChunk: vi.fn<Catalog['stageChunk']>(),
    readCapabilities: vi.fn<Catalog['readCapabilities']>(async () => []),
    stageBlobChunk: vi.fn<Catalog['stageBlobChunk']>()
  }
  return destination
}

/** A host server's real import, behind manifests sent as the RPC handler receives them. */
export function storeBackedMurcottdMigrationDestination(server: Store): Catalog {
  const sent = (manifest: MurcottdMigrationManifest): MurcottdMigrationManifest => {
    const raw = JSON.parse(JSON.stringify(manifest))
    assertMurcottdMigrationManifestDigest(raw)
    return parseMurcottdMigrationManifest(raw)
  }
  return {
    readState: async (manifest) => server.getMurcottdMigrationCatalogState(sent(manifest)),
    stage: async (manifest) => server.stageMurcottdMigrationCatalog(sent(manifest)),
    commit: async (manifest) => server.commitStagedMurcottdMigrationCatalog(sent(manifest)),
    abort: async (manifest) => {
      const result = server.abortStagedMurcottdMigrationCatalog(sent(manifest))
      return result.aborted ? result : { ...result, durableAbsent: true as const }
    },
    abortByReference: async (reference) =>
      server.abortStagedMurcottdMigrationCatalogByReference(reference),
    stageChunk: async (request) => server.stageMurcottdMigrationSnapshotChunk(request),
    readCapabilities: async () => advertisedMurcottdMigrationDestinationCapabilities(),
    stageBlobChunk: async (request) => server.stageMurcottdMigrationBlobChunk(request)
  }
}
