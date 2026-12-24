/** Journal only additions made after conversion to the same server; retain the full journal chain and source rows. Stage conflicts leave the changed mark and source intact; uncertain outcomes keep the journal for resume. */
import {
  MURCOTTD_MIGRATION_SOURCE_CUTOVER_VERSION,
  type MurcottdMigrationSourceCutover
} from '../../../../shared/murcottd-migration/murcottd-migration-source-cutover'
import type { MurcottdDeltaMoveResult } from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import { recordManagedMurcottdMigration } from '../../../../shared/remote-runtime/host-store/runtime-environment-managed-murcottd-store'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../../persistence/loading-store/store'
import {
  abortMurcottdMigrationCutover,
  commitMurcottdMigrationDestination,
  type MurcottdMigrationCutoverContext,
  type MurcottdMigrationDestinationCatalog
} from './murcottd-migration-cutover-coordinator'
import {
  findMurcottdMigrationSourceCutoverForTarget,
  listMurcottdMigrationCutoverChainForTarget,
  removeMurcottdMigrationSourceCutover,
  writeMurcottdMigrationSourceCutover
} from '../../../persistence/migrating-murcottd-catalog/cutover-journals/murcottd-migration-cutover-journal'
import {
  committedMurcottdMigrationChain,
  murcottdDeltaSourceStore,
  planMurcottdDeltaMove,
  unfinishedMurcottdDelta,
  type MurcottdDeltaMovePlan
} from './murcottd-migration-delta-plan'
import { assertMurcottdMigrationRequestFits } from '../catalog/murcottd-migration-request-budget'
import { retainMurcottdMigrationSource } from '../../../persistence/migrating-murcottd-catalog/retained-source/murcottd-migration-source-retention'
import {
  assessMurcottdMigrationTerminals,
  type MurcottdMigrationTerminalVerdict,
  retireProvenExitedLeases,
  type CensusHostRelayTerminals
} from '../../../ssh/migration-source/murcottd-migration-terminal-gate'
import {
  currentMurcottdSourceFingerprint,
  murcottdCatalogFingerprint,
  unmovedMurcottdSourceRows,
  withKeptMurcottdSourceRows
} from '../../../persistence/migrating-murcottd-catalog/retained-source/murcottd-retained-source'
import { collectMurcottdMigrationSourceCatalog } from '../../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-source-catalog'
import type { SshTargetMurcottdClaims } from '../../../ssh/targets/ssh-target-murcottd-claims'
import { murcottdMigrationRefusalReason } from './murcottd-migration-refusal-reason'
import { errorMessage } from '../../../../shared/errors/error-message'

type MurcottdDeltaMoveArgs = {
  userDataPath: string
  store: Store
  claims: SshTargetMurcottdClaims
  target: SshTarget
  environment: KnownRuntimeEnvironment
  /** Build the destination after opening its tunnel: re-pairing during open can replace commit credentials. */
  connectDestination: () => Promise<MurcottdMigrationDestinationCatalog>
  /** Host census proves exit or identifies terminals preserved by the legacy bridge. */
  censusHost?: CensusHostRelayTerminals | null
  /** Serialize journal-through-commit with all other lifecycle changes to this host. */
  runTargetLifecycle: <T>(targetId: string, operation: () => Promise<T>) => Promise<T>
  now?: () => Date
}

export async function runMurcottdDeltaMove(
  args: MurcottdDeltaMoveArgs
): Promise<MurcottdDeltaMoveResult> {
  const { userDataPath, store, target } = args
  const now = args.now ?? (() => new Date())
  const plan = planMurcottdDeltaMove(userDataPath, store, target, { now })
  // Capture baseline with the manifest before awaiting so both describe the same source.
  const planned = currentMurcottdSourceFingerprint(store, target)
  if (!plan.resumes && plan.added.length === 0) {
    return refuse('murcottd_delta_nothing_new', 'An older build added nothing new to move.')
  }
  if (plan.blockers.length > 0) {
    return {
      ...refuse(
        'murcottd_migration_preflight_blocked',
        murcottdMigrationRefusalReason(plan.blockers)
      ),
      blockers: plan.blockers
    }
  }
  if (!plan.resumes) {
    // Reject before journaling or an unsendable delta could pin the fence permanently.
    assertMurcottdMigrationRequestFits({ manifest: plan.manifest })
  }
  const terminals = await assessMurcottdMigrationTerminals(store, target.id, args.censusHost)
  if (terminals.verdict !== 'exited' && terminals.verdict !== 'bridged') {
    return refuse('murcottd_migration_terminals', terminals.reason)
  }
  const settled: SettledTerminals = terminals
  retireProvenExitedLeases(store, target.id, terminals)
  return args.runTargetLifecycle(target.id, async () => {
    // Another move may have journaled or finished while waiting for the lifecycle lock.
    const changedAt = store.getSshTarget(target.id)?.murcottdFence?.sourceChangedAt
    const head = findMurcottdMigrationSourceCutoverForTarget(userDataPath, target.id)
    if (!changedAt || head?.migrationId !== (plan.resumes ?? plan.head).migrationId) {
      return refuse('murcottd_delta_superseded', 'Another move of this host ran first.')
    }
    // Source remains writable before fencing; edits during census must not silently become the manifest's baseline.
    if (!plan.resumes && planned !== currentMurcottdSourceFingerprint(store, target)) {
      return refuse(
        'murcottd_delta_source_changed',
        'This host changed while the move was starting. Try the move again.'
      )
    }
    const cutover = plan.resumes ?? journalDelta(args, plan, planned, settled, now)
    return commitDelta(args, plan, cutover, changedAt, now)
  })
}

type SettledTerminals = Extract<MurcottdMigrationTerminalVerdict, { verdict: 'exited' | 'bridged' }>

function journalDelta(
  args: MurcottdDeltaMoveArgs,
  plan: MurcottdDeltaMovePlan,
  planned: string,
  terminals: SettledTerminals,
  now: () => Date
): MurcottdMigrationSourceCutover {
  const timestamp = now().toISOString()
  const cutover: MurcottdMigrationSourceCutover = {
    version: MURCOTTD_MIGRATION_SOURCE_CUTOVER_VERSION,
    migrationId: plan.manifest.migrationId,
    phase: 'source-fenced',
    startedAt: timestamp,
    updatedAt: timestamp,
    destinationEnvironmentId: plan.environmentId,
    destinationName: plan.head.destinationName,
    sshTargetId: args.target.id,
    sshTargetGeneration: plan.head.sshTargetGeneration,
    manifestSha256: plan.manifest.manifestSha256,
    provenPtyIds: terminals.verdict === 'exited' ? terminals.provenPtyIds : [],
    // COMPAT(legacy-relay-bridge): a move leaves relay terminals running for the bridge too.
    ...(terminals.verdict === 'bridged' ? { bridgedPtyIds: terminals.bridgedPtyIds } : {}),
    supersedesMigrationId: plan.head.migrationId,
    // Retained rows must match the whole source captured with this manifest.
    sourceBaselineFingerprint: planned,
    manifest: plan.manifest
  }
  writeMurcottdMigrationSourceCutover(args.userDataPath, cutover)
  return cutover
}

async function commitDelta(
  args: MurcottdDeltaMoveArgs,
  plan: MurcottdDeltaMovePlan,
  cutover: MurcottdMigrationSourceCutover,
  changedAt: string,
  now: () => Date
): Promise<MurcottdDeltaMoveResult> {
  const { userDataPath, store, target } = args
  // Clear the changed mark and freeze source for the move.
  store.updateSshTarget(target.id, { murcottdFence: { environmentId: plan.environmentId } })
  await args.claims.flush()
  // Record before any new/resumed commit so rollback cannot cross the migration.
  await recordManagedMurcottdMigration(userDataPath, plan.environmentId, now().toISOString())
  let destination: MurcottdMigrationDestinationCatalog
  try {
    destination = await args.connectDestination()
  } catch (error) {
    // No request reached the server; keep the journal for later resume.
    await restoreChangedMark(args, cutover, changedAt)
    throw error
  }
  const context: MurcottdMigrationCutoverContext = {
    userDataPath,
    store: plan.source,
    freshSource: () => murcottdDeltaSourceStore(store, target, plan.moved, cutover.manifest),
    claims: args.claims,
    destination,
    now
  }
  try {
    const committed = await commitMurcottdMigrationDestination(context, cutover.migrationId)
    if (committed.phase !== 'destination-committed' && committed.phase !== 'source-retired') {
      throw new Error(`murcottd_migration_commit_not_proven:${committed.phase}`)
    }
  } catch (error) {
    const released = await releaseUncommittedDelta(args, context, cutover, changedAt)
    if (released === 'released') {
      return refuse('murcottd_delta_refused_by_server', errorMessage(error))
    }
    if (released === 'kept') {
      throw error
    }
  }
  await retainMurcottdMigrationSource(userDataPath, cutover.migrationId, store, now)
  return { outcome: 'moved', migrationId: cutover.migrationId }
}

/** Release only on proven destination absence; otherwise retain journal for resume. Restore the host's changed mark either way. */
async function releaseUncommittedDelta(
  args: MurcottdDeltaMoveArgs,
  context: MurcottdMigrationCutoverContext,
  cutover: MurcottdMigrationSourceCutover,
  changedAt: string
): Promise<'released' | 'committed' | 'kept'> {
  const restoreMark = (): Promise<void> => restoreChangedMark(args, cutover, changedAt)
  try {
    const result = await abortMurcottdMigrationCutover(context, cutover.migrationId, async () => {
      // Restore the mark first so a crash during journal removal leaves a resumable marked host.
      await restoreMark()
      removeMurcottdMigrationSourceCutover(args.userDataPath, cutover.migrationId)
    })
    return result.outcome === 'released' ? 'released' : 'committed'
  } catch {
    await restoreMark()
    return 'kept'
  }
}

async function restoreChangedMark(
  args: Pick<MurcottdDeltaMoveArgs, 'store' | 'claims'>,
  cutover: MurcottdMigrationSourceCutover,
  changedAt: string
): Promise<void> {
  args.store.updateSshTarget(cutover.sshTargetId, {
    murcottdFence: { environmentId: cutover.destinationEnvironmentId, sourceChangedAt: changedAt }
  })
  await args.claims.flush()
}

/** Keep older-build changes only in retained profile rows. */
export async function keepMurcottdServerVersion(args: {
  userDataPath: string
  store: Store
  claims: SshTargetMurcottdClaims
  target: SshTarget
}): Promise<void> {
  const environmentId = args.target.murcottdFence?.environmentId
  const chain = listMurcottdMigrationCutoverChainForTarget(args.userDataPath, args.target.id)
  if (unfinishedMurcottdDelta(chain)) {
    // Unfinished moves may already have copied rows; only commit/abort can decide.
    throw new Error('murcottd_delta_move_unfinished')
  }
  const head = committedMurcottdMigrationChain(chain).at(-1)
  if (!environmentId || !args.target.murcottdFence?.sourceChangedAt || !head) {
    throw new Error('murcottd_delta_not_changed')
  }
  const current = collectMurcottdMigrationSourceCatalog(args.store, args.target)
  const unmoved = unmovedMurcottdSourceRows(current, committedMurcottdMigrationChain(chain))
  writeMurcottdMigrationSourceCutover(args.userDataPath, {
    ...withKeptMurcottdSourceRows(head, unmoved),
    // Explicit reconcile accepts the current retained source as the new baseline.
    sourceBaselineFingerprint: murcottdCatalogFingerprint(current)
  })
  args.store.updateSshTarget(args.target.id, { murcottdFence: { environmentId } })
  await args.claims.flush()
}

function refuse(
  code: string,
  reason: string
): Extract<MurcottdDeltaMoveResult, { outcome: 'refused' }> {
  return { outcome: 'refused', code, reason }
}
