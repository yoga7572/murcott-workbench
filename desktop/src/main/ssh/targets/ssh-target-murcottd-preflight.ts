/** Read-only export preflight: catalog rows and representable dormant state can migrate; ownership, live leases and untransferred dependencies block. */
import { isLiveSshPtyLease } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../persistence/loading-store/store'
import type {
  MurcottdMigrationBlocker,
  MurcottdMigrationPreflight
} from '../../../shared/murcottd-migration/murcottd-migration-preflight'
import {
  createMurcottdMigrationManifest,
  type MurcottdMigrationExportStore
} from '../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-migration-manifest-export'
import {
  collectTargetCatalogBlockers,
  resolveMurcottdPreflightTarget
} from './ssh-target-murcottd-claims'
import { collectUntransferredDependentBlockers } from './ssh-target-murcottd-dependents'
import {
  preservesMurcottdMigrationBridgedPanes,
  type MurcottdMigrationPaneLeasePredicate
} from '../migration-source/murcottd-migration-bridged-panes'

export type MurcottdMigrationPreflightStore = MurcottdMigrationExportStore &
  Pick<
    Store,
    'getSshTarget' | 'getSshRemotePtyLeases' | 'inspectMurcottdMigrationUntransferredDependencies'
  >

/** `owner` passes the environment's own fence only when its migration journal is on disk. */
export function preflightMurcottdMigrationExport(
  store: MurcottdMigrationPreflightStore,
  targetId: string,
  owner?: { environmentId: string; recorded: boolean },
  /** COMPAT(legacy-relay-bridge): leases a bridged proof left running for the bridge. */
  bridgedPtyIds: readonly string[] = []
): MurcottdMigrationPreflight {
  const resolved = resolveMurcottdPreflightTarget(store, targetId, owner)
  if ('result' in resolved) {
    return resolved.result
  }
  const { target } = resolved
  const blockers: MurcottdMigrationBlocker[] = [...collectTargetCatalogBlockers(store, target)]
  const terminalLeases = store
    .getSshRemotePtyLeases(targetId)
    .filter((lease) => isLiveSshPtyLease(lease) && !bridgedPtyIds.includes(lease.ptyId))
    .map(({ ptyId, worktreeId, tabId, leafId, state, updatedAt }) => ({
      ptyId,
      worktreeId,
      tabId,
      leafId,
      state,
      updatedAt
    }))
  if (terminalLeases.length > 0) {
    // A relay PTY cannot move to murcottd; its work must finish first.
    blockers.push({
      code: 'murcottd_migration_direct_ssh_terminal_leases',
      category: 'live-or-unverifiable',
      terminalLeases
    })
  }
  blockers.push(
    ...collectUntransferredDependentBlockers(store, createMurcottdMigrationManifest(store, target))
  )
  return {
    targetId,
    targetLabel: target.label,
    claimable: !blockers.some(isBlockingMurcottdMigrationBlocker),
    blockers
  }
}

/** Confirmed Move anyway can leave saved state, but desktop drafts that cannot be left still block. */
export function leaveBehindClearsMurcottdMigrationBlockers(
  store: MurcottdMigrationPreflightStore & Pick<Store, 'createMurcottdMigrationLeaveBehindView'>,
  targetId: string,
  bridgedPtyIds: readonly string[] = [],
  isBridgedPaneLease?: MurcottdMigrationPaneLeasePredicate
): boolean {
  const view = store.createMurcottdMigrationLeaveBehindView(targetId)
  const preflight = preflightMurcottdMigrationExport(
    {
      ...view,
      getSshTarget: (id) => store.getSshTarget(id),
      getSshRemotePtyLeases: (id) => store.getSshRemotePtyLeases(id)
    },
    targetId,
    undefined,
    bridgedPtyIds
  )
  const target = store.getSshTarget(targetId)
  return (
    preflight.claimable &&
    target !== undefined &&
    preservesMurcottdMigrationBridgedPanes(
      createMurcottdMigrationManifest(view, target).payload,
      store.getSshRemotePtyLeases(targetId),
      bridgedPtyIds,
      isBridgedPaneLease
    )
  )
}

/** Only saved state blocks: a confirmed "Move anyway" may leave it on this desktop. */
export function onlyLeavableMurcottdMigrationBlockers(
  blockers: readonly MurcottdMigrationBlocker[]
): boolean {
  const blocking = blockers.filter(isBlockingMurcottdMigrationBlocker)
  return (
    blocking.length > 0 &&
    blocking.every((blocker) => blocker.code === 'murcottd_migration_dependent_state')
  )
}

export function isBlockingMurcottdMigrationBlocker(blocker: MurcottdMigrationBlocker): boolean {
  return (
    blocker.category !== 'drainable-static-state' &&
    blocker.code !== 'murcottd_migration_saved_port_forwards'
  )
}
