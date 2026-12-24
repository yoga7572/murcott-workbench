/** Subtract earlier migrations' currently retained rows/state; export only additions. Never merge overlapping old source copies over server-owned state. */
import type {
  MurcottdDeltaMovePreview,
  MurcottdDeltaMoveRow
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import type {
  MurcottdMigrationCatalogPayload,
  MurcottdMigrationManifest
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import {
  isRetainedMurcottdMigrationSourceCutover,
  type MurcottdMigrationSourceCutover
} from '../../../../shared/murcottd-migration/murcottd-migration-source-cutover'

import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../../persistence/loading-store/store'
import { collectMurcottdMigrationSourceCatalog } from '../../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-source-catalog'
import { listMurcottdMigrationCutoverChainForTarget } from '../../../persistence/migrating-murcottd-catalog/cutover-journals/murcottd-migration-cutover-journal'
import {
  createMurcottdMigrationManifest,
  murcottdMigrationCatalogIds,
  type MurcottdMigrationCatalogIds
} from '../../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-migration-manifest-export'
import type { MurcottdMigrationSnapshotSource } from '../transfers/murcottd-migration-snapshot-coordinator'
import { collectUntransferredDependentBlockers } from '../../../ssh/targets/ssh-target-murcottd-dependents'
import type { MurcottdMigrationPreflightStore } from '../../../ssh/targets/ssh-target-murcottd-preflight'

export type MurcottdDeltaSourceStore = MurcottdMigrationPreflightStore &
  MurcottdMigrationSnapshotSource

export function unfinishedMurcottdDelta(
  chain: readonly MurcottdMigrationSourceCutover[]
): MurcottdMigrationSourceCutover | null {
  const head = chain.at(-1)
  return head?.supersedesMigrationId &&
    head.phase !== 'source-retired' &&
    !isRetainedMurcottdMigrationSourceCutover(head)
    ? head
    : null
}

export function committedMurcottdMigrationChain(
  chain: readonly MurcottdMigrationSourceCutover[]
): MurcottdMigrationSourceCutover[] {
  return (unfinishedMurcottdDelta(chain) ? chain.slice(0, -1) : chain).filter(
    (cutover) => cutover.phase === 'destination-committed' || cutover.phase === 'source-retired'
  )
}

export function murcottdDeltaSourceStore(
  store: Store,
  target: SshTarget,
  moved: readonly MurcottdMigrationSourceCutover[],
  /** Older interrupted deltas may still include server-owned groups. */
  journaled?: MurcottdMigrationManifest
): MurcottdDeltaSourceStore {
  const ids = murcottdMigrationCatalogIds(moved.map((cutover) => cutover.manifest.payload))
  // Never move projects/groups already owned through earlier links.
  const linked = moved.flatMap((cutover) => cutover.linkedRepositoryIds ?? [])
  const linkedGroups = moved.flatMap((cutover) => cutover.linkedProjectGroupIds ?? [])
  const linkedFolders = moved.flatMap((cutover) => cutover.linkedFolderWorkspaceIds ?? [])
  // New rows reference server-owned groups; exporting retained copies could overwrite newer server edits.
  const serverGroups = new Set([...ids.projectGroupIds, ...linkedGroups])
  const exported = new Set(journaled?.payload.projectGroups.map((group) => group.id))
  return murcottdSourceStoreWithout(
    store,
    target,
    {
      ...ids,
      repositoryIds: new Set([...ids.repositoryIds, ...linked]),
      folderWorkspaceIds: new Set([...ids.folderWorkspaceIds, ...linkedFolders]),
      projectGroupIds: serverGroups
    },
    moved.at(-1)?.destinationEnvironmentId,
    new Set([...serverGroups].filter((id) => !exported.has(id)))
  )
}

export function murcottdSourceStoreWithout(
  store: Store,
  target: SshTarget,
  owned: MurcottdMigrationCatalogIds,
  destinationEnvironmentId: string | undefined,
  /** Groups the server's record wins for: never exported, even while a moving row sits in one. */
  serverGroupIds: ReadonlySet<string> = new Set()
): MurcottdDeltaSourceStore {
  const ownedNow = createMurcottdMigrationManifest(store, target, {
    destinationEnvironmentId,
    onlyCatalog: owned
  })
  const view = store.createMurcottdMigrationDeltaView(ownedNow)
  return {
    ...view,
    serverOwnedProjectGroupIds: serverGroupIds,
    getSshTarget: (id) => store.getSshTarget(id),
    getSshRemotePtyLeases: (id) => store.getSshRemotePtyLeases(id),
    readMurcottdMigrationSourceSnapshotChunk: (...args) =>
      store.readMurcottdMigrationSourceSnapshotChunk(...args)
  }
}

export type MurcottdDeltaMovePlan = MurcottdDeltaMovePreview & {
  manifest: MurcottdMigrationManifest
  moved: MurcottdMigrationSourceCutover[]
  head: MurcottdMigrationSourceCutover
  resumes: MurcottdMigrationSourceCutover | null
  source: MurcottdDeltaSourceStore
}

export function planMurcottdDeltaMove(
  userDataPath: string,
  store: Store,
  target: SshTarget,
  options: { migrationId?: string; now?: () => Date } = {}
): MurcottdDeltaMovePlan {
  const environmentId = target.murcottdFence?.environmentId
  if (!environmentId || !target.murcottdFence?.sourceChangedAt) {
    throw new Error('murcottd_delta_not_changed')
  }
  const chain = listMurcottdMigrationCutoverChainForTarget(userDataPath, target.id)
  const resumes = unfinishedMurcottdDelta(chain)
  const moved = committedMurcottdMigrationChain(chain)
  const head = chain.at(resumes ? -2 : -1)
  if (
    !head ||
    !isRetainedMurcottdMigrationSourceCutover(head) ||
    moved.at(-1)?.migrationId !== head.migrationId
  ) {
    throw new Error('murcottd_delta_no_retained_migration')
  }
  const source = murcottdDeltaSourceStore(store, target, moved, resumes?.manifest)
  const manifest =
    resumes?.manifest ??
    createMurcottdMigrationManifest(source, target, {
      migrationId: options.migrationId,
      now: options.now,
      destinationEnvironmentId: environmentId
    })
  const current = collectMurcottdMigrationSourceCatalog(store, target)
  return {
    sshTargetId: target.id,
    environmentId,
    added: catalogRows(manifest.payload),
    notReflected: notReflected(
      current,
      moved.map((cutover) => cutover.manifest.payload)
    ),
    blockers: collectUntransferredDependentBlockers(source, manifest),
    manifest,
    moved,
    head,
    resumes,
    source
  }
}

function catalogRows(catalog: MurcottdMigrationCatalogPayload): MurcottdDeltaMoveRow[] {
  return [
    ...catalog.repositories.map((row) => ({
      kind: 'repository' as const,
      id: row.id,
      label: row.displayName
    })),
    ...catalog.folderWorkspaces.map((row) => ({
      kind: 'folder-workspace' as const,
      id: row.id,
      label: row.name
    })),
    ...catalog.projectGroups.map((row) => ({
      kind: 'project-group' as const,
      id: row.id,
      label: row.name
    }))
  ]
}

/** Rows earlier migrations moved that an older build has since changed or removed. */
function notReflected(
  current: MurcottdMigrationCatalogPayload,
  movedPayloads: readonly MurcottdMigrationCatalogPayload[]
): MurcottdDeltaMovePreview['notReflected'] {
  const latestMoved = new Map<string, { row: MurcottdDeltaMoveRow; identity: string }>()
  for (const payload of movedPayloads) {
    for (const row of catalogRows(payload)) {
      latestMoved.set(`${row.kind}:${row.id}`, { row, identity: identityOf(payload, row) })
    }
  }
  const currentByKey = new Map(
    catalogRows(current).map((row) => [`${row.kind}:${row.id}`, identityOf(current, row)])
  )
  const edited: MurcottdDeltaMoveRow[] = []
  const removed: MurcottdDeltaMoveRow[] = []
  for (const [key, moved] of latestMoved) {
    const identity = currentByKey.get(key)
    if (identity === undefined) {
      removed.push(moved.row)
    } else if (identity !== moved.identity) {
      edited.push(moved.row)
    }
  }
  return { edited, removed }
}

function identityOf(catalog: MurcottdMigrationCatalogPayload, row: MurcottdDeltaMoveRow): string {
  switch (row.kind) {
    case 'repository': {
      const repo = catalog.repositories.find((entry) => entry.id === row.id)
      return `${repo?.path}\0${repo?.displayName}`
    }
    case 'folder-workspace': {
      const folder = catalog.folderWorkspaces.find((entry) => entry.id === row.id)
      return `${folder?.folderPath}\0${folder?.name}`
    }
    case 'project-group':
      return catalog.projectGroups.find((entry) => entry.id === row.id)?.name ?? ''
  }
}
