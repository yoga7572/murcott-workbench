import type {
  MurcottdMigrationCatalogAbortResult,
  MurcottdMigrationCatalogReference,
  MurcottdMigrationCatalogReferenceAbortResult,
  MurcottdMigrationCatalogState,
  MurcottdMigrationManifest
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type {
  MurcottdMigrationSnapshotChunkRequest,
  MurcottdMigrationSnapshotChunkResult
} from '../../../../shared/murcottd-migration/murcottd-migration-scrollback'
import type {
  MurcottdMigrationBlobChunkRequest,
  MurcottdMigrationBlobChunkResult,
  MurcottdMigrationBlobDescriptor
} from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import {
  abortStagedMurcottdMigrationCatalogByReferenceDurably,
  abortStagedMurcottdMigrationCatalogDurably,
  commitStagedMurcottdMigrationCatalogDurably,
  getMurcottdMigrationCatalogState,
  stageMurcottdMigrationCatalogDurably
} from './murcottd-migration-catalog-import'
import { MurcottRuntimeWithTerminalTurnStops } from '../../terminal/stop/terminal-turn-stop-request'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

type MigrationStoreKey =
  | 'stageMurcottdMigrationCatalog'
  | 'commitStagedMurcottdMigrationCatalog'
  | 'stageMurcottdMigrationSnapshotChunk'
  | 'stageMurcottdMigrationBlobChunk'
  | 'abortStagedMurcottdMigrationCatalog'
  | 'abortStagedMurcottdMigrationCatalogByReference'
  | 'getMurcottdMigrationCatalogState'
  | 'flushPendingOrThrowAsync'

export abstract class MurcottRuntimeWithMigrationCatalog extends MurcottRuntimeWithTerminalTurnStops {
  async stageMurcottdMigrationCatalog(
    manifest: MurcottdMigrationManifest,
    options: { signal?: AbortSignal } = {}
  ): Promise<MurcottdMigrationCatalogState> {
    return stageMurcottdMigrationCatalogDurably({
      store: this.requireMigrationStore(
        'stageMurcottdMigrationCatalog',
        'flushPendingOrThrowAsync'
      ),
      manifest,
      signal: options.signal
    })
  }

  async commitStagedMurcottdMigrationCatalog(
    manifest: MurcottdMigrationManifest,
    options: {
      signal?: AbortSignal
      expectedBlobs?: readonly MurcottdMigrationBlobDescriptor[]
    } = {}
  ): Promise<MurcottdMigrationCatalogState> {
    return commitStagedMurcottdMigrationCatalogDurably({
      store: this.requireMigrationStore(
        'commitStagedMurcottdMigrationCatalog',
        'flushPendingOrThrowAsync'
      ),
      manifest,
      signal: options.signal,
      expectedBlobs: options.expectedBlobs,
      worktreeHasLiveShells: this.migrationWorktreeHasLiveShells,
      onDurableCommit: () => {
        this.invalidateResolvedWorktreeCache()
        this.notifyReposChanged()
      }
    })
  }

  stageMurcottdMigrationSnapshotChunk(
    request: MurcottdMigrationSnapshotChunkRequest
  ): MurcottdMigrationSnapshotChunkResult {
    // SAFETY: The virtual Store may differ from the checked Store; preserve its native failure.
    return this.requireMigrationStore('stageMurcottdMigrationSnapshotChunk')
      .stageMurcottdMigrationSnapshotChunk!(request)
  }

  stageMurcottdMigrationBlobChunk(
    request: MurcottdMigrationBlobChunkRequest
  ): MurcottdMigrationBlobChunkResult {
    // SAFETY: The virtual Store may differ from the checked Store; preserve its native failure.
    return this.requireMigrationStore('stageMurcottdMigrationBlobChunk')
      .stageMurcottdMigrationBlobChunk!(request)
  }

  async abortStagedMurcottdMigrationCatalog(
    manifest: MurcottdMigrationManifest,
    options: { signal?: AbortSignal } = {}
  ): Promise<MurcottdMigrationCatalogAbortResult> {
    return abortStagedMurcottdMigrationCatalogDurably({
      store: this.requireMigrationStore(
        'abortStagedMurcottdMigrationCatalog',
        'flushPendingOrThrowAsync'
      ),
      manifest,
      signal: options.signal
    })
  }

  async abortStagedMurcottdMigrationCatalogByReference(
    reference: MurcottdMigrationCatalogReference,
    options: { signal?: AbortSignal } = {}
  ): Promise<MurcottdMigrationCatalogReferenceAbortResult> {
    return abortStagedMurcottdMigrationCatalogByReferenceDurably({
      store: this.requireMigrationStore(
        'abortStagedMurcottdMigrationCatalogByReference',
        'flushPendingOrThrowAsync'
      ),
      reference,
      signal: options.signal
    })
  }

  getMurcottdMigrationCatalogState(
    manifest: MurcottdMigrationManifest
  ): MurcottdMigrationCatalogState {
    return getMurcottdMigrationCatalogState({
      store: this.requireMigrationStore('getMurcottdMigrationCatalogState'),
      manifest,
      worktreeHasLiveShells: this.migrationWorktreeHasLiveShells
    })
  }

  /** Install deferred migrated history after host-shell discovery; unanswered inventory retries on the next catalog query. */
  async installPendingMurcottdMigrationShellHistory(): Promise<void> {
    const store = this.store
    // Every daemon start calls this; no pending blobs must cost no inventory.
    if (
      !store?.installPendingMurcottdMigrationReceivedBlobs ||
      !store.hasPendingMurcottdMigrationShellHistory?.()
    ) {
      return
    }
    // Inventory first to find restart-surviving shells; real worktrees preserve their restored orchestration receipts.
    if (
      this.ptyController?.listProcesses &&
      !(await this.refreshPtyWorktreeRecordsWithControllerInventory([
        ...(await this.getResolvedWorktreeMap()).values()
      ]))
    ) {
      console.warn(
        '[murcottd-migration] shell history waits: the terminal inventory did not answer'
      )
      return
    }
    store.installPendingMurcottdMigrationReceivedBlobs({
      worktreeHasLiveShells: this.migrationWorktreeHasLiveShells
    })
  }

  override onPtyExit(
    ...args: Parameters<MurcottRuntimeWithTerminalTurnStops['onPtyExit']>
  ): ReturnType<MurcottRuntimeWithTerminalTurnStops['onPtyExit']> {
    const worktreeId = this.ptysById.get(args[0])?.worktreeId
    const result = super.onPtyExit(...args)
    if (worktreeId) {
      try {
        this.store?.installDeferredMurcottdMigrationShellHistory?.(worktreeId, {
          worktreeHasLiveShells: this.migrationWorktreeHasLiveShells
        })
      } catch (error) {
        console.error('[murcottd-migration] installing deferred shell history failed:', error)
      }
    }
    return result
  }

  // Migrated history belongs here; same-id SSH twins never write it.
  private readonly migrationWorktreeHasLiveShells = (worktreeId: string): boolean =>
    this.getLivePtyIdsForWorktree(worktreeId, 'every', undefined, { resolvedConnectionId: null })
      .size > 0

  // Check the captured Store, not a potentially different virtual return.
  private requireMigrationStore(...methods: MigrationStoreKey[]): RuntimeStore {
    const store = this.store
    if (!store || methods.some((method) => typeof store[method] !== 'function')) {
      throw new Error('runtime_unavailable')
    }
    return this.requireStore()
  }
}
