/** Finished automation runs travel as one blob; the signed manifest carries only its digest, so run
 * history never bounds the manifest. Format changes require a new capability. */
import type { AutomationRun } from '../automations/history/automation-run'
import type { MurcottdMigrationBlobDescriptor } from './murcottd-migration-blob-transfer'
import {
  serializeMurcottdMigrationValue,
  type MurcottdMigrationAutomationRunHistoryRef,
  type MurcottdMigrationManifest
} from './murcottd-migration-manifest'
import { parseMurcottdMigrationCatalogPayload } from './murcottd-migration-manifest-validation'
import { requiredRecord } from './murcottd-migration-dormant-value-validation'

const MURCOTTD_MIGRATION_AUTOMATION_RUN_HISTORY_VERSION = 1

/** Canonical, so a re-export of an unchanged source reproduces the journaled digest. */
export function serializeMurcottdMigrationAutomationRunHistory(
  runs: readonly AutomationRun[]
): string {
  return serializeMurcottdMigrationValue({
    version: MURCOTTD_MIGRATION_AUTOMATION_RUN_HISTORY_VERSION,
    runs
  })
}

export function murcottdMigrationAutomationRunHistoryBlob(
  ref: MurcottdMigrationAutomationRunHistoryRef
): MurcottdMigrationBlobDescriptor {
  return { blobKind: 'automation-run-history', key: 'migration', ...ref }
}

/** Blobs the manifest itself names; its commit is refused until they are staged. */
export function murcottdMigrationManifestBlobs(
  manifest: Pick<MurcottdMigrationManifest, 'payload'>
): MurcottdMigrationBlobDescriptor[] {
  const ref = manifest.payload.dormantState?.automationRunHistory
  return ref ? [murcottdMigrationAutomationRunHistoryBlob(ref)] : []
}

/** The manifest with its runs inline, validated against its own catalog as inline runs would be. */
export function withMurcottdMigrationAutomationRunHistory<
  T extends Pick<MurcottdMigrationManifest, 'payload'>
>(manifest: T, text: string): T {
  let document: unknown
  try {
    document = JSON.parse(text)
  } catch {
    throw new Error('murcottd_migration_automation_run_history_invalid')
  }
  const record = requiredRecord(document, 'murcottd_migration_automation_run_history_invalid')
  if (record.version !== MURCOTTD_MIGRATION_AUTOMATION_RUN_HISTORY_VERSION) {
    throw new Error('murcottd_migration_automation_run_history_version_unsupported')
  }
  const { automationRunHistory: _ref, ...dormantState } = manifest.payload.dormantState ?? {}
  return {
    ...manifest,
    payload: parseMurcottdMigrationCatalogPayload({
      ...manifest.payload,
      dormantState: { ...dormantState, automationRuns: record.runs }
    })
  }
}
