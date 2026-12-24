import { createHash } from 'node:crypto'
import type { MurcottdMigrationCatalogPayload } from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import {
  MAX_MURCOTTD_MIGRATION_FOLDER_WORKSPACES,
  MAX_MURCOTTD_MIGRATION_REPOSITORIES
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest-fields'

import {
  isRetainedMurcottdMigrationSourceCutover,
  type MurcottdMigrationSourceCutover
} from '../../../../shared/murcottd-migration/murcottd-migration-source-cutover'

import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { getMurcottdSshDeployment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../loading-store/store'
import { collectMurcottdMigrationSourceCatalog } from '../source/catalog/murcottd-source-catalog'
import {
  listMurcottdMigrationCutoverChainForTarget,
  writeMurcottdMigrationSourceCutover
} from '../cutover-journals/murcottd-migration-cutover-journal'

import { murcottdMigrationCatalogIds } from '../source/catalog/murcottd-migration-manifest-export'
import type { CatalogStore } from '../source/catalog/murcottd-source-visibility'

type TargetStore = Pick<Store, 'getSshTargets' | 'updateSshTarget'>

/** Keep the identity-only fingerprint format stable for older builds; timestamps must not create source changes. */
export function murcottdCatalogFingerprint(catalog: MurcottdMigrationCatalogPayload): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        catalog.repositories.map((repo) => `${repo.id}\0${repo.path}`).sort(),
        catalog.folderWorkspaces.map((folder) => `${folder.id}\0${folder.folderPath}`).sort(),
        catalog.projectGroups.map((group) => group.id).sort()
      ])
    )
    .digest('hex')
}

export function currentMurcottdSourceFingerprint(
  store: CatalogStore,
  target: Pick<SshTarget, 'id'>
): string {
  return murcottdCatalogFingerprint(collectMurcottdMigrationSourceCatalog(store, target))
}

type UnmovedMurcottdSourceRows = { repositoryIds: string[]; folderWorkspaceIds: string[] }

/** Delta candidates exclude moved/linked/explicitly kept projects and folders. Group organization alone never represents new server work. */
export function unmovedMurcottdSourceRows(
  current: MurcottdMigrationCatalogPayload,
  chain: readonly MurcottdMigrationSourceCutover[]
): UnmovedMurcottdSourceRows {
  const moved = murcottdMigrationCatalogIds(chain.map((cutover) => cutover.manifest.payload))
  const repositories = new Set([
    ...moved.repositoryIds,
    ...chain.flatMap((cutover) => [
      ...(cutover.linkedRepositoryIds ?? []),
      ...(cutover.keptRepositoryIds ?? [])
    ])
  ])
  const folders = new Set([
    ...moved.folderWorkspaceIds,
    ...chain.flatMap((cutover) => [
      ...(cutover.linkedFolderWorkspaceIds ?? []),
      ...(cutover.keptFolderWorkspaceIds ?? [])
    ])
  ])
  return {
    repositoryIds: current.repositories.map((row) => row.id).filter((id) => !repositories.has(id)),
    folderWorkspaceIds: current.folderWorkspaces
      .map((row) => row.id)
      .filter((id) => !folders.has(id))
  }
}

function retainedMurcottdSourceBaseline(head: MurcottdMigrationSourceCutover): string {
  return head.sourceBaselineFingerprint ?? murcottdCatalogFingerprint(head.manifest.payload)
}

export function withKeptMurcottdSourceRows(
  head: MurcottdMigrationSourceCutover,
  unmoved: UnmovedMurcottdSourceRows
): MurcottdMigrationSourceCutover {
  const keptRepositoryIds = [...(head.keptRepositoryIds ?? []), ...unmoved.repositoryIds]
  const keptFolderWorkspaceIds = [
    ...(head.keptFolderWorkspaceIds ?? []),
    ...unmoved.folderWorkspaceIds
  ]
  // Beyond kept-row bounds, the baseline fingerprint still records explicit reconciliation.
  return keptRepositoryIds.length <= MAX_MURCOTTD_MIGRATION_REPOSITORIES &&
    keptFolderWorkspaceIds.length <= MAX_MURCOTTD_MIGRATION_FOLDER_WORKSPACES
    ? { ...head, keptRepositoryIds, keptFolderWorkspaceIds }
    : head
}

type RetainedSourceReview = {
  verdict: 'unchanged' | 'changed'
  unrecordedKeptRows: UnmovedMurcottdSourceRows | null
}

/** New rows mark changed only when baseline differs; older explicit-keeps lack row lists and rely on that baseline. */
function reviewRetainedMurcottdSource(
  store: CatalogStore,
  target: Pick<SshTarget, 'id'>,
  chain: readonly MurcottdMigrationSourceCutover[],
  head: MurcottdMigrationSourceCutover
): RetainedSourceReview {
  const current = collectMurcottdMigrationSourceCatalog(store, target)
  const unmoved = unmovedMurcottdSourceRows(current, chain)
  if (unmoved.repositoryIds.length === 0 && unmoved.folderWorkspaceIds.length === 0) {
    return { verdict: 'unchanged', unrecordedKeptRows: null }
  }
  if (murcottdCatalogFingerprint(current) !== retainedMurcottdSourceBaseline(head)) {
    return { verdict: 'changed', unrecordedKeptRows: null }
  }
  return { verdict: 'unchanged', unrecordedKeptRows: unmoved }
}

/** At startup, restore generation-matched managed fences and detect retained-source additions. Failed reconciliation leaves state unchanged. */
export async function reconcileManagedMurcottdSshTargets(
  userDataPath: string,
  store: CatalogStore & TargetStore,
  now: () => Date = () => new Date()
): Promise<void> {
  try {
    await restoreFencesFromManagedServers(userDataPath, store)
    markChangedRetainedSources(userDataPath, store, now)
  } catch (error) {
    console.warn('[ssh] Could not reconcile managed Murcott server hosts:', error)
  }
}

async function restoreFencesFromManagedServers(
  userDataPath: string,
  store: TargetStore
): Promise<void> {
  const targets = new Map(store.getSshTargets().map((target) => [target.id, target]))
  for (const environment of await listEnvironments(userDataPath)) {
    const deployment = getMurcottdSshDeployment(environment)
    const target = deployment ? targets.get(deployment.sshTargetId) : undefined
    // Recreated ids identify new registrations; restore fences only for matching generation.
    if (target && !target.murcottdFence && target.generation === deployment?.sshTargetGeneration) {
      store.updateSshTarget(target.id, { murcottdFence: { environmentId: environment.id } })
    }
  }
}

function markChangedRetainedSources(
  userDataPath: string,
  store: CatalogStore & TargetStore,
  now: () => Date
): void {
  for (const target of store.getSshTargets()) {
    const fence = target.murcottdFence
    const chain = fence ? listMurcottdMigrationCutoverChainForTarget(userDataPath, target.id) : []
    const head = chain.at(-1)
    if (!fence || !head || fence.environmentId !== head.destinationEnvironmentId) {
      continue
    }
    // Restore an interrupted delta's changed mark so reconnect resumes its journal.
    const interruptedDelta =
      head.supersedesMigrationId !== undefined &&
      (head.phase === 'source-fenced' || head.phase === 'destination-staged')
    const review =
      !interruptedDelta && isRetainedMurcottdMigrationSourceCutover(head)
        ? reviewRetainedMurcottdSource(store, target, chain, head)
        : null
    const kept = review?.unrecordedKeptRows
      ? withKeptMurcottdSourceRows(head, review.unrecordedKeptRows)
      : head
    if (kept !== head) {
      // Record kept rows once so later group edits cannot turn them into new additions.
      writeMurcottdMigrationSourceCutover(userDataPath, kept)
    }
    if (fence.sourceChangedAt) {
      // Clear older builds' marks for removals/group edits that delta migration cannot carry (#31523).
      if (review?.verdict === 'unchanged') {
        const { sourceChangedAt: _lifted, ...unmarked } = fence
        store.updateSshTarget(target.id, { murcottdFence: unmarked })
      }
      continue
    }
    if (interruptedDelta || review?.verdict === 'changed') {
      store.updateSshTarget(target.id, {
        murcottdFence: { ...fence, sourceChangedAt: now().toISOString() }
      })
    }
  }
}
