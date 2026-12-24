// Export copies of relay-hosted SSH state without mutating source rows.
import {
  MURCOTTD_MIGRATION_SCROLLBACK_CHUNK_BYTES,
  type MurcottdMigrationTerminalScrollbackSnapshot
} from '../../../../../shared/murcottd-migration/murcottd-migration-scrollback'
import type {
  MurcottdMigrationCatalogPayload,
  MurcottdMigrationDormantStatePayload,
  MurcottdMigrationManifest,
  MurcottdMigrationManifestSource
} from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import { assertMurcottdMigrationManifestDigest } from '../../../../murcottd/migration/murcottd-migration-manifest-digest'
import type { StoreRuntimeState } from '../../../loading-store/store-runtime-state'
import {
  collectMurcottdMigrationUntransferredDependencyCensus,
  type MurcottdMigrationSourceDependencyCensus
} from '../sessions/murcottd-source-dependency-census'
import {
  collectMurcottdMigrationSourceDormantState,
  type MurcottdMigrationSourceDormantInspection
} from '../dormancy/murcottd-source-dormant-state'
import { readMurcottdMigrationSourceScrollbackChunk } from '../scrollback/murcottd-source-scrollback-state'
import {
  createMurcottdMigrationDeltaView,
  type MurcottdMigrationDeltaView
} from './murcottd-source-delta-view'
import { syncMurcottdMigrationScrollbackRetention } from '../scrollback/murcottd-source-scrollback-retention'
import { createMurcottdMigrationLeaveBehindView } from './murcottd-source-leave-behind-view'
import {
  collectMurcottdMigrationSourceDrafts,
  type MurcottdMigrationSourceDrafts
} from '../worktrees/murcottd-source-draft-rename'

type MurcottdSourceExportRuntime = Pick<
  StoreRuntimeState,
  'state' | 'terminalScrollbackSnapshotStorage' | 'retainedScrollbackRefsByMigrationId'
>

const murcottdSourceExportContext = Symbol('MurcottdSourceExportPersistence')

export class MurcottdSourceExportPersistence {
  readonly [murcottdSourceExportContext]: MurcottdSourceExportRuntime

  constructor(runtime: MurcottdSourceExportRuntime) {
    this[murcottdSourceExportContext] = runtime
  }

  collectMurcottdMigrationSourceDormantState(
    source: MurcottdMigrationManifestSource,
    catalog: MurcottdMigrationCatalogPayload,
    destinationEnvironmentId?: string
  ): MurcottdMigrationDormantStatePayload {
    const runtime = this[murcottdSourceExportContext]
    return collectMurcottdMigrationSourceDormantState(
      runtime.state,
      source,
      catalog,
      runtime.terminalScrollbackSnapshotStorage,
      destinationEnvironmentId
    ).payload
  }

  /** The export plus what it could not carry, for a move that must refuse rather than drop rows. */
  inspectMurcottdMigrationSourceDormantState(
    source: MurcottdMigrationManifestSource,
    catalog: MurcottdMigrationCatalogPayload,
    destinationEnvironmentId?: string,
    daemonHistoryLeaf?: (tabId: string, leafId: string) => boolean
  ): MurcottdMigrationSourceDormantInspection {
    const runtime = this[murcottdSourceExportContext]
    return collectMurcottdMigrationSourceDormantState(
      runtime.state,
      source,
      catalog,
      runtime.terminalScrollbackSnapshotStorage,
      destinationEnvironmentId,
      daemonHistoryLeaf
    )
  }

  collectMurcottdMigrationSourceDrafts(
    manifest: MurcottdMigrationManifest
  ): MurcottdMigrationSourceDrafts {
    return collectMurcottdMigrationSourceDrafts(this[murcottdSourceExportContext].state, manifest)
  }

  createMurcottdMigrationDeltaView(moved: MurcottdMigrationManifest): MurcottdMigrationDeltaView {
    return createMurcottdMigrationDeltaView(this[murcottdSourceExportContext], moved)
  }

  /** Preview "Move anyway" without recording consent. */
  createMurcottdMigrationLeaveBehindView(targetId: string): MurcottdMigrationDeltaView {
    return createMurcottdMigrationLeaveBehindView(this[murcottdSourceExportContext], targetId)
  }

  inspectMurcottdMigrationUntransferredDependencies(
    manifest: MurcottdMigrationManifest
  ): MurcottdMigrationSourceDependencyCensus {
    const runtime = this[murcottdSourceExportContext]
    return collectMurcottdMigrationUntransferredDependencyCensus(
      runtime.state,
      manifest,
      runtime.terminalScrollbackSnapshotStorage
    )
  }

  /** Retain unfinished migrations' snapshots even if their tabs close. */
  syncMurcottdMigrationScrollbackRetention(pending: readonly MurcottdMigrationManifest[]): void {
    syncMurcottdMigrationScrollbackRetention(this[murcottdSourceExportContext], pending)
  }

  /** Verify snapshot bytes against the signed manifest so changed buffers cannot be transferred. */
  readMurcottdMigrationSourceSnapshotChunk(
    manifest: MurcottdMigrationManifest,
    ref: string,
    offset: number
  ): { bytesBase64: string; totalBytes: number; eof: boolean } {
    assertMurcottdMigrationManifestDigest(manifest)
    const descriptor: MurcottdMigrationTerminalScrollbackSnapshot | undefined =
      manifest.payload.dormantState?.terminalScrollbackSnapshots?.find((entry) => entry.ref === ref)
    if (!descriptor) {
      throw new Error('murcottd_migration_source_snapshot_unknown')
    }
    const runtime = this[murcottdSourceExportContext]
    return readMurcottdMigrationSourceScrollbackChunk({
      state: runtime.state,
      descriptor,
      retained: [...runtime.retainedScrollbackRefsByMigrationId.values()].some((refs) =>
        refs.has(ref)
      ),
      offset,
      length: MURCOTTD_MIGRATION_SCROLLBACK_CHUNK_BYTES,
      storage: runtime.terminalScrollbackSnapshotStorage
    })
  }
}
