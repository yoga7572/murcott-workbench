/** Persist journal, fence, then profile flush before remote calls. Crashes may leave a non-authoritative stale journal; a fence without a journal requires destination evidence before release. */
import { randomUUID } from 'node:crypto'
import { getManagedMurcottdFenceEnvironmentId } from '../../../shared/remote-runtime/ssh/managed-murcottd-ssh-owner'
import type { MurcottdMigrationBlocker } from '../../../shared/murcottd-migration/murcottd-migration-preflight'
import {
  MURCOTTD_MIGRATION_SOURCE_CUTOVER_VERSION,
  type MurcottdMigrationSourceCutover
} from '../../../shared/murcottd-migration/murcottd-migration-source-cutover'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { assertMurcottdMigrationRequestFits } from '../../managed-server/migration/catalog/murcottd-migration-request-budget'
import { createMurcottdMigrationManifest } from '../../persistence/migrating-murcottd-catalog/source/catalog/murcottd-migration-manifest-export'
import {
  findMurcottdMigrationSourceCutoverForTarget,
  removeMurcottdMigrationSourceCutover,
  writeMurcottdMigrationSourceCutover
} from '../../persistence/migrating-murcottd-catalog/cutover-journals/murcottd-migration-cutover-journal'
import {
  confirmMurcottdMigrationTerminalsUnderFence,
  type MurcottdMigrationTerminalVerdict
} from './murcottd-migration-terminal-gate'
import type { SshTargetMurcottdClaims } from '../targets/ssh-target-murcottd-claims'
import {
  isBlockingMurcottdMigrationBlocker,
  preflightMurcottdMigrationExport,
  type MurcottdMigrationPreflightStore
} from '../targets/ssh-target-murcottd-preflight'
import { murcottdMigrationRefusalReason } from '../../managed-server/migration/cutover/murcottd-migration-refusal-reason'
import {
  preservesMurcottdMigrationBridgedPanes,
  type MurcottdMigrationPaneLeasePredicate
} from './murcottd-migration-bridged-panes'

export const MURCOTTD_MIGRATION_LEAVE_BEHIND_TERMINALS = 'murcottd_migration_leave_behind_terminals'
export const MURCOTTD_MIGRATION_LEAVE_BEHIND_TERMINALS_REASON =
  'Move anyway needs every terminal on this host closed first, and Murcott could not confirm they all exited. Close them, or end them on the host, then connect again.'

export type MurcottdMigrationFenceState =
  | { state: 'none' }
  | { state: 'fenced'; cutover: MurcottdMigrationSourceCutover }
  /** Empty-host deploys record provisioning intent instead of a migration journal. */
  | { state: 'owned-by-deploy'; environmentId: string }
  /** Unexplained ownership requires recovery, never automatic release. */
  | { state: 'fenced-unverifiable'; environmentId: string }
  /** Stale journals grant no staging authority. */
  | { state: 'stale-journal'; cutover: MurcottdMigrationSourceCutover }

/** Throws when the journal cannot be read: an unreadable record keeps the host fenced. */
export function resolveMurcottdMigrationFence(
  userDataPath: string,
  target: SshTarget
): MurcottdMigrationFenceState {
  const cutover = findMurcottdMigrationSourceCutoverForTarget(userDataPath, target.id)
  const ownerEnvironmentId = getManagedMurcottdFenceEnvironmentId(target)
  if (cutover) {
    return ownerEnvironmentId === cutover.destinationEnvironmentId &&
      target.generation === cutover.sshTargetGeneration
      ? { state: 'fenced', cutover }
      : { state: 'stale-journal', cutover }
  }
  if (!ownerEnvironmentId) {
    return { state: 'none' }
  }
  return target.murcottdProvisioning
    ? { state: 'owned-by-deploy', environmentId: ownerEnvironmentId }
    : { state: 'fenced-unverifiable', environmentId: ownerEnvironmentId }
}

export type MurcottdMigrationFenceResult =
  | { outcome: 'fenced'; cutover: MurcottdMigrationSourceCutover; resumed: boolean }
  | {
      outcome: 'refused'
      verdict: 'live' | 'unverifiable'
      code: string
      reason: string
      blockers?: MurcottdMigrationBlocker[]
    }

export async function fenceMurcottdMigrationSource(args: {
  userDataPath: string
  store: MurcottdMigrationPreflightStore
  claims: SshTargetMurcottdClaims
  targetId: string
  destinationEnvironmentId: string
  destinationName: string
  terminalProof: MurcottdMigrationTerminalVerdict
  isBridgedPaneLease?: MurcottdMigrationPaneLeasePredicate
  now?: () => Date
  signal?: AbortSignal
}): Promise<MurcottdMigrationFenceResult> {
  const target = args.store.getSshTarget(args.targetId)
  if (!target) {
    return refuse('unverifiable', 'murcottd_migration_target_not_found', 'The SSH host is gone.')
  }
  const existing = resolveMurcottdMigrationFence(args.userDataPath, target)
  if (existing.state === 'fenced') {
    return existing.cutover.destinationEnvironmentId === args.destinationEnvironmentId
      ? { outcome: 'fenced', cutover: existing.cutover, resumed: true }
      : refuse('live', 'murcottd_migration_in_progress', 'Another migration holds this SSH host.')
  }
  if (existing.state !== 'none') {
    return refuse(
      'unverifiable',
      `murcottd_migration_${existing.state.replaceAll('-', '_')}`,
      fenceStateReason(existing)
    )
  }
  const proof = args.terminalProof
  if (proof.verdict !== 'exited' && proof.verdict !== 'bridged') {
    return refuse(proof.verdict, 'murcottd_migration_terminals', proof.reason)
  }
  const preflight = preflightMurcottdMigrationExport(
    args.store,
    target.id,
    undefined,
    proof.verdict === 'bridged' ? proof.bridgedPtyIds : []
  )
  if (!preflight.claimable) {
    return {
      ...refuse(
        // Only a proven blocker reads live; one that is merely unanswered stays unverifiable.
        preflight.blockers
          .filter(isBlockingMurcottdMigrationBlocker)
          .every((blocker) => blocker.category === 'live-or-unverifiable')
          ? 'unverifiable'
          : 'live',
        'murcottd_migration_preflight_blocked',
        murcottdMigrationRefusalReason(preflight.blockers)
      ),
      blockers: preflight.blockers
    }
  }
  const generation = args.claims.ensureGeneration(target.id)
  const now = (args.now ?? (() => new Date()))().toISOString()
  const manifest = createMurcottdMigrationManifest(
    args.store,
    { ...target, generation },
    { migrationId: randomUUID(), destinationEnvironmentId: args.destinationEnvironmentId }
  )
  if (
    proof.verdict === 'bridged' &&
    target.managedServerLeaveBehind &&
    !preservesMurcottdMigrationBridgedPanes(
      manifest.payload,
      args.store.getSshRemotePtyLeases(target.id),
      proof.bridgedPtyIds,
      args.isBridgedPaneLease
    )
  ) {
    return refuse(
      proof.relayVerdict,
      MURCOTTD_MIGRATION_LEAVE_BEHIND_TERMINALS,
      MURCOTTD_MIGRATION_LEAVE_BEHIND_TERMINALS_REASON
    )
  }
  // Reject before journaling so an unsendable manifest cannot pin the fence.
  assertMurcottdMigrationRequestFits({ manifest })
  const cutover: MurcottdMigrationSourceCutover = {
    version: MURCOTTD_MIGRATION_SOURCE_CUTOVER_VERSION,
    migrationId: manifest.migrationId,
    phase: 'source-fenced',
    startedAt: now,
    updatedAt: now,
    destinationEnvironmentId: args.destinationEnvironmentId,
    destinationName: args.destinationName,
    sshTargetId: target.id,
    sshTargetGeneration: generation,
    manifestSha256: manifest.manifestSha256,
    provenPtyIds: proof.verdict === 'exited' ? proof.provenPtyIds : [],
    ...(proof.verdict === 'bridged' ? { bridgedPtyIds: proof.bridgedPtyIds } : {}),
    // Capture before commit; this journaled export is the evidence of what the destination receives.
    manifest
  }
  writeMurcottdMigrationSourceCutover(args.userDataPath, cutover)
  args.claims.fenceForMigration(target.id, args.destinationEnvironmentId, generation)
  await args.claims.flush(args.signal)
  // Recheck under fence for terminals started after the original proof.
  const underFence = confirmMurcottdMigrationTerminalsUnderFence(
    args.store,
    target.id,
    args.terminalProof
  )
  if (underFence.verdict !== 'exited' && underFence.verdict !== 'bridged') {
    await releaseUnstagedFence(args, cutover)
    return refuse(underFence.verdict, 'murcottd_migration_terminals', underFence.reason)
  }
  return { outcome: 'fenced', cutover, resumed: false }
}

type FenceReleaseArgs = {
  userDataPath: string
  claims: SshTargetMurcottdClaims
  signal?: AbortSignal
}

async function releaseUnstagedFence(
  args: FenceReleaseArgs,
  cutover: MurcottdMigrationSourceCutover
): Promise<void> {
  if (cutover.phase !== 'source-fenced') {
    throw new Error('murcottd_migration_fence_release_after_stage')
  }
  await releaseMurcottdMigrationFence(args, cutover)
}

/** Drop owner before journal so an interrupted release leaves a harmless stale journal, never unexplained ownership. */
export async function releaseMurcottdMigrationFence(
  args: FenceReleaseArgs,
  cutover: MurcottdMigrationSourceCutover
): Promise<void> {
  args.claims.release(cutover.sshTargetId, cutover.destinationEnvironmentId)
  await args.claims.flush(args.signal)
  removeMurcottdMigrationSourceCutover(args.userDataPath, cutover.migrationId)
}

/** Unregistered destinations could stage nothing; registered destinations must prove durable abort instead. */
export async function releaseUndeployedMigrationFence(args: {
  userDataPath: string
  claims: SshTargetMurcottdClaims
  targetId: string
  isDestinationRegistered: (environmentId: string) => boolean | Promise<boolean>
  signal?: AbortSignal
}): Promise<'released' | 'none'> {
  const cutover = findMurcottdMigrationSourceCutoverForTarget(args.userDataPath, args.targetId)
  if (!cutover) {
    return 'none'
  }
  if (await args.isDestinationRegistered(cutover.destinationEnvironmentId)) {
    throw new Error('murcottd_migration_destination_registered')
  }
  await releaseUnstagedFence(args, cutover)
  return 'released'
}

function fenceStateReason(state: MurcottdMigrationFenceState): string {
  switch (state.state) {
    case 'owned-by-deploy':
      return 'Murcott already runs on this SSH host.'
    case 'fenced-unverifiable':
      return 'This SSH host is held for a migration whose record is missing. Recover it from this host’s Murcott server first.'
    case 'stale-journal':
      return 'A migration record names this SSH host but its fence is gone. Resolve that migration first.'
    case 'fenced':
    case 'none':
      return 'This SSH host is not in a state a migration can start from.'
  }
}

function refuse(
  verdict: 'live' | 'unverifiable',
  code: string,
  reason: string
): Extract<MurcottdMigrationFenceResult, { outcome: 'refused' }> {
  return { outcome: 'refused', verdict, code, reason }
}
