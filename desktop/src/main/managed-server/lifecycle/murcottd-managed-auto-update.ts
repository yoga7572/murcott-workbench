import {
  planManagedMurcottdAutoUpdate,
  type ManagedMurcottdAutoUpdateSkip
} from './murcottd-managed-update-decision'
import { MurcottdCrashLoopError } from './murcottd-managed-crash-loop'
import { materializeMurcottdArtifact } from '../../murcottd/artifact-slots/murcottd-artifact-materializer'
import {
  MurcottdArtifactsUnavailableError,
  MurcottdHostUnsupportedError
} from '../../murcottd/diagnostics/murcottd-host-unavailable'
import { findIncompleteManagedMurcottdMigration } from './murcottd-managed-migration-status'
import { MURCOTTD_ACTIVATION_FENCE_BUSY_CODE } from '../activation/murcottd-activation-fence-hold'
import { resolveLinkedMurcottdContext } from './murcottd-managed-runtime-context'
import { runManagedMurcottdUpdate } from './murcottd-runtime-maintenance'
import { withManagedMurcottdLifecycle } from './murcottd-managed-lifecycle'
import type { MurcottdUpdateDeferCode } from '../activation/murcottd-update-plan'
import { readLocalFullVersion } from '../install/remote-versioned-install'

export type ManagedMurcottdAutoUpdateOutcome =
  | { outcome: 'skipped'; reason: ManagedMurcottdAutoUpdateSkip }
  | { outcome: 'updated'; activeVersion: string }
  | { outcome: 'deferred'; code: string; reason: string }
  /** Candidate rejection or update failure; consult host state before assuming the incumbent serves. */
  | { outcome: 'failed'; reason: string }

const WAITING_CODES: ReadonlySet<string> = new Set<
  MurcottdUpdateDeferCode | typeof MURCOTTD_ACTIVATION_FENCE_BUSY_CODE
>([
  MURCOTTD_ACTIVATION_FENCE_BUSY_CODE,
  'murcottd_update_terminals_running',
  'murcottd_update_terminal_census_unavailable',
  'murcottd_update_strands_live_terminals',
  'murcottd_update_daemon_protocol_unverifiable',
  'murcottd_update_ends_in_process_terminals',
  'murcottd_update_chats_running',
  'murcottd_update_chats_uncounted'
])

/** Temporary deferrals retry on later connects; interrupted activations require recovery. */
export function isWaitingMurcottdUpdateDeferral(code: string): boolean {
  return WAITING_CODES.has(code)
}

export async function autoUpdateManagedMurcottdEnvironment(
  userDataPath: string,
  args: {
    environmentId: string
    appVersion: string
    /** Read under the lifecycle lock to observe prior overlapping attempts. */
    failedBefore: () => boolean
    onUpdating: () => void
  }
): Promise<ManagedMurcottdAutoUpdateOutcome> {
  return await withManagedMurcottdLifecycle(userDataPath, args.environmentId, async (managed) => {
    // Restarting during migration would race cutover staging.
    if (findIncompleteManagedMurcottdMigration(userDataPath, managed.environment.id)) {
      return { outcome: 'skipped', reason: 'migrating' }
    }
    const context = await resolveLinkedMurcottdContext(managed.environment, managed.deployment)
    const candidateVersion = await bundledManagedMurcottdVersion(context.serverTarget)
    const plan = planManagedMurcottdAutoUpdate({
      record: context.activationRecord,
      candidateVersion,
      appVersion: args.appVersion,
      failedBefore: args.failedBefore()
    })
    if (plan.action === 'skip') {
      return { outcome: 'skipped', reason: plan.reason }
    }
    args.onUpdating()
    let lockedSkip: ManagedMurcottdAutoUpdateSkip | null = null
    try {
      const result = await runManagedMurcottdUpdate(userDataPath, managed, context, {
        // Another desktop may activate or stop a newer build during upload; recheck under the fence.
        admitRecord: (record) => {
          const locked = planManagedMurcottdAutoUpdate({
            record,
            candidateVersion,
            appVersion: args.appVersion,
            failedBefore: false
          })
          if (locked.action === 'update') {
            return null
          }
          lockedSkip = locked.reason
          return `Auto-update skipped under the host fence: ${locked.reason}.`
        }
      })
      if (lockedSkip) {
        return { outcome: 'skipped', reason: lockedSkip }
      }
      if (result.outcome !== 'deferred') {
        return { outcome: 'updated', activeVersion: result.activeVersion }
      }
      return isWaitingMurcottdUpdateDeferral(result.code)
        ? { outcome: 'deferred', code: result.code, reason: result.reason }
        : { outcome: 'failed', reason: result.reason }
    } catch (error) {
      // The host already runs this build; the brake's reason shows on its server status instead.
      if (error instanceof MurcottdCrashLoopError) {
        return { outcome: 'skipped', reason: 'current' }
      }
      return { outcome: 'failed', reason: error instanceof Error ? error.message : String(error) }
    }
  })
}

type MurcottdTarget = Parameters<typeof materializeMurcottdArtifact>[0]

// Packaged templates cannot change during this session; avoid repeated hashing.
const bundledVersions = new Map<MurcottdTarget, Promise<string | null>>()

/** This build's murcottd version for `target`; null when the build bundles none for it. */
export function bundledManagedMurcottdVersion(target: MurcottdTarget): Promise<string | null> {
  let version = bundledVersions.get(target)
  if (!version) {
    version = materializeMurcottdArtifact(target).then(readLocalFullVersion, (error: unknown) => {
      if (
        error instanceof MurcottdHostUnsupportedError ||
        error instanceof MurcottdArtifactsUnavailableError
      ) {
        return null
      }
      throw error
    })
    // A transient local failure must not stick for the session.
    version.catch(() => bundledVersions.delete(target))
    bundledVersions.set(target, version)
  }
  return version
}
