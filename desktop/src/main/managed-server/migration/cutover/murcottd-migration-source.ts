/** Expose fenced-source checks/release through the cutover port; conversion owns terminal assessment, export and fence acquisition. */
import type { MurcottdMigrationSourceKind } from '../../../../shared/murcottd-migration/murcottd-migration-source-kind'
import type {
  MurcottdMigrationCatalogPayload,
  MurcottdMigrationManifest
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type { MurcottdMigrationSourceCutover } from '../../../../shared/murcottd-migration/murcottd-migration-source-cutover'
import type {
  MurcottdMigrationExportedBlob,
  MurcottdMigrationManifestExportOptions
} from '../../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-migration-manifest-export'
import type {
  MurcottdMigrationFenceResult,
  MurcottdMigrationFenceState
} from '../../../ssh/migration-source/murcottd-migration-source-fence'
import type { MurcottdMigrationTerminalVerdict } from '../../../ssh/migration-source/murcottd-migration-terminal-gate'

export type MurcottdMigrationSourceCutoverPort = {
  /** Before every stage and commit; throws unless the fenced source still matches the journal.
   * Returns the bytes of the blobs its manifest names, which that match proves are the journaled ones. */
  verifyFence: (cutover: MurcottdMigrationSourceCutover) => MurcottdMigrationExportedBlob[]
  /** Drops the fence, then the journal; only on proof the destination holds nothing. */
  releaseFence: (cutover: MurcottdMigrationSourceCutover) => Promise<void>
}

type MurcottdMigrationFenceAcquireArgs = {
  destinationEnvironmentId: string
  destinationName: string
  terminalProof: MurcottdMigrationTerminalVerdict
  now?: () => Date
  signal?: AbortSignal
}

export type MurcottdMigrationSource = MurcottdMigrationSourceCutoverPort & {
  readonly kind: MurcottdMigrationSourceKind
  readonly journalKey: string
  collectCatalog: () => MurcottdMigrationCatalogPayload
  /** Rewrite paths before signing; export must not mutate source. */
  exportManifest: (options?: MurcottdMigrationManifestExportOptions) => MurcottdMigrationManifest
  /** Before the fence. Loss of contact is `unverifiable`, never `exited`. */
  assessTerminals: () => Promise<MurcottdMigrationTerminalVerdict>
  retireProvenExitedTerminals: (proof: MurcottdMigrationTerminalVerdict) => void
  /** Throws when the journal cannot be read: an unreadable record keeps the source fenced. */
  resolveFence: () => MurcottdMigrationFenceState
  /** Journal, then fence, then flush, then the terminal re-check under the fence. */
  acquireFence: (args: MurcottdMigrationFenceAcquireArgs) => Promise<MurcottdMigrationFenceResult>
}
