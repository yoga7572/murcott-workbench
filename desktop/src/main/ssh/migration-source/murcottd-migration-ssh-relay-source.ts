import { MURCOTTD_MIGRATION_SSH_RELAY_SOURCE_KIND } from '../../../shared/murcottd-migration/murcottd-migration-source-kind'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { collectMurcottdMigrationSourceCatalog } from '../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-source-catalog'
import type { Store } from '../../persistence/loading-store/store'
import { createMurcottdMigrationManifest } from '../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-migration-manifest-export'
import { IDENTITY_MURCOTTD_MIGRATION_PATH_REWRITER } from '../../persistence/migrating-murcottd-catalog/path-rewrite/murcottd-migration-path-rewrite'
import type {
  MurcottdMigrationSource,
  MurcottdMigrationSourceCutoverPort
} from '../../managed-server/migration/cutover/murcottd-migration-source'
import { assertMurcottdMigrationSourceUnchanged } from './murcottd-migration-source-assertions'
import {
  fenceMurcottdMigrationSource,
  releaseMurcottdMigrationFence,
  resolveMurcottdMigrationFence
} from './murcottd-migration-source-fence'
import {
  assessMurcottdMigrationTerminals,
  retireProvenExitedLeases,
  type CensusHostRelayTerminals
} from './murcottd-migration-terminal-gate'
import type { SshTargetMurcottdClaims } from '../targets/ssh-target-murcottd-claims'
import type { MurcottdMigrationPreflightStore } from '../targets/ssh-target-murcottd-preflight'
import type { MurcottdMigrationPaneLeasePredicate } from './murcottd-migration-bridged-panes'

type SshRelayCutoverDeps = {
  userDataPath: string
  store: MurcottdMigrationPreflightStore
  claims: SshTargetMurcottdClaims
  /** Rebuild copied stores for every check so later edits remain visible. */
  freshSource?: () => MurcottdMigrationPreflightStore
  signal?: AbortSignal
}

export function sshRelayMigrationCutoverPort(
  deps: SshRelayCutoverDeps
): MurcottdMigrationSourceCutoverPort {
  return {
    verifyFence: (cutover) =>
      assertMurcottdMigrationSourceUnchanged(
        { userDataPath: deps.userDataPath, store: deps.freshSource?.() ?? deps.store },
        cutover
      ),
    releaseFence: (cutover) => releaseMurcottdMigrationFence(deps, cutover)
  }
}

export function createSshRelayMigrationSource(
  deps: SshRelayCutoverDeps & {
    store: MurcottdMigrationPreflightStore &
      Pick<Store, 'getSshRemotePtyLeases' | 'markSshRemotePtyLease'>
    target: SshTarget
    /** Every relay endpoint on the host's account; without it exit can never be proven. */
    censusHost?: CensusHostRelayTerminals | null
    isBridgedPaneLease?: MurcottdMigrationPaneLeasePredicate
  }
): MurcottdMigrationSource {
  const { userDataPath, store, target } = deps
  return {
    ...sshRelayMigrationCutoverPort(deps),
    kind: MURCOTTD_MIGRATION_SSH_RELAY_SOURCE_KIND,
    journalKey: target.id,
    collectCatalog: () => collectMurcottdMigrationSourceCatalog(store, target),
    exportManifest: (options = {}) =>
      createMurcottdMigrationManifest(store, target, {
        ...options,
        rewrite: IDENTITY_MURCOTTD_MIGRATION_PATH_REWRITER
      }),
    assessTerminals: () => assessMurcottdMigrationTerminals(store, target.id, deps.censusHost),
    retireProvenExitedTerminals: (proof) => retireProvenExitedLeases(store, target.id, proof),
    resolveFence: () => resolveMurcottdMigrationFence(userDataPath, target),
    acquireFence: (args) =>
      fenceMurcottdMigrationSource({
        userDataPath,
        store,
        claims: deps.claims,
        targetId: target.id,
        isBridgedPaneLease: deps.isBridgedPaneLease,
        ...args
      })
  }
}
