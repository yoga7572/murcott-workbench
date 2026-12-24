import type {
  MurcottdMigrationCatalogAbortResult,
  MurcottdMigrationCatalogReference,
  MurcottdMigrationCatalogReferenceAbortResult,
  MurcottdMigrationCatalogState,
  MurcottdMigrationManifest
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type { MurcottdMigrationBlobDescriptor } from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import type { Store } from '../../../persistence/loading-store/store'

/** A moved history waits while a shell runs in its worktree: that shell would overwrite it. */
type WorktreeHasLiveShells = (worktreeId: string) => boolean

type MurcottdMigrationCatalogFlushStore = Partial<Pick<Store, 'flushPendingOrThrowAsync'>>
type MurcottdMigrationCatalogStageStore = MurcottdMigrationCatalogFlushStore &
  Partial<Pick<Store, 'stageMurcottdMigrationCatalog'>>
type MurcottdMigrationCatalogCommitStore = MurcottdMigrationCatalogFlushStore &
  Partial<
    Pick<Store, 'commitStagedMurcottdMigrationCatalog' | 'installMurcottdMigrationReceivedBlobs'>
  >
type MurcottdMigrationCatalogAbortStore = MurcottdMigrationCatalogFlushStore &
  Partial<Pick<Store, 'abortStagedMurcottdMigrationCatalog'>>
type MurcottdMigrationCatalogAbortByReferenceStore = MurcottdMigrationCatalogFlushStore &
  Partial<Pick<Store, 'abortStagedMurcottdMigrationCatalogByReference'>>

export async function stageMurcottdMigrationCatalogDurably(args: {
  store: MurcottdMigrationCatalogStageStore
  manifest: MurcottdMigrationManifest
  signal?: AbortSignal
}): Promise<MurcottdMigrationCatalogState> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.stageMurcottdMigrationCatalog!(args.manifest)
  await flushMigrationState(args.store, args.signal)
  return result
}

export async function commitStagedMurcottdMigrationCatalogDurably(args: {
  store: MurcottdMigrationCatalogCommitStore
  manifest: MurcottdMigrationManifest
  signal?: AbortSignal
  expectedBlobs?: readonly MurcottdMigrationBlobDescriptor[]
  onDurableCommit: () => void
  worktreeHasLiveShells?: WorktreeHasLiveShells
}): Promise<MurcottdMigrationCatalogState> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.commitStagedMurcottdMigrationCatalog!(
    args.manifest,
    args.expectedBlobs ? { expectedBlobs: args.expectedBlobs } : {}
  )
  await flushMigrationState(args.store, args.signal)
  args.onDurableCommit()
  installReceivedBlobs(args.store, args.manifest, args.worktreeHasLiveShells)
  return result
}

/** After the durable commit, on its retries and state queries; the store load retries too. */
function installReceivedBlobs(
  store: Partial<Pick<Store, 'installMurcottdMigrationReceivedBlobs'>>,
  manifest: MurcottdMigrationManifest,
  worktreeHasLiveShells: WorktreeHasLiveShells | undefined
): void {
  try {
    store.installMurcottdMigrationReceivedBlobs?.(manifest, { worktreeHasLiveShells })
  } catch (error) {
    // The catalog is committed; a failed install keeps its blob for the next retry.
    console.error('[murcottd-migration] installing received blobs failed:', error)
  }
}

export async function abortStagedMurcottdMigrationCatalogDurably(args: {
  store: MurcottdMigrationCatalogAbortStore
  manifest: MurcottdMigrationManifest
  signal?: AbortSignal
}): Promise<MurcottdMigrationCatalogAbortResult> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.abortStagedMurcottdMigrationCatalog!(args.manifest)
  // An already-absent retry may follow an in-memory abort whose flush failed.
  if (result.state === 'absent') {
    await flushMigrationState(args.store, args.signal)
    return { ...result, durableAbsent: true }
  }
  return result
}

export async function abortStagedMurcottdMigrationCatalogByReferenceDurably(args: {
  store: MurcottdMigrationCatalogAbortByReferenceStore
  reference: MurcottdMigrationCatalogReference
  signal?: AbortSignal
}): Promise<MurcottdMigrationCatalogReferenceAbortResult> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.abortStagedMurcottdMigrationCatalogByReference!(args.reference)
  await flushMigrationState(args.store, args.signal)
  // Either answer is flushed first, so a source that cannot re-send the manifest may act on it.
  return result.state === 'absent'
    ? { ...result, durableAbsent: true }
    : { ...result, durableCommitted: true }
}

export function getMurcottdMigrationCatalogState(args: {
  store: Partial<
    Pick<Store, 'getMurcottdMigrationCatalogState' | 'installMurcottdMigrationReceivedBlobs'>
  >
  manifest: MurcottdMigrationManifest
  worktreeHasLiveShells?: WorktreeHasLiveShells
}): MurcottdMigrationCatalogState {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  const result = args.store.getMurcottdMigrationCatalogState!(args.manifest)
  if (result.state === 'committed') {
    installReceivedBlobs(args.store, args.manifest, args.worktreeHasLiveShells)
  }
  return result
}

function flushMigrationState(
  store: MurcottdMigrationCatalogFlushStore,
  signal?: AbortSignal
): Promise<void> {
  // SAFETY: Returned or mutable Store slots retain their original native missing-method failure.
  return store.flushPendingOrThrowAsync!({
    signal,
    drainToStableGeneration: false
  })
}
