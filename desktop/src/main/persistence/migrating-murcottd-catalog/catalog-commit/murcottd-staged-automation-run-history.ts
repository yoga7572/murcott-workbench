import {
  murcottdMigrationAutomationRunHistoryBlob,
  withMurcottdMigrationAutomationRunHistory
} from '../../../../shared/murcottd-migration/murcottd-migration-automation-run-history'
import type { MurcottdMigrationManifest } from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import { readMurcottdMigrationBlob } from '../blob-transfer/murcottd-migration-blob-staging'

/** The manifest signs the history's digest, so its rows import with the catalog or not at all. */
export function withStagedAutomationRunHistory(
  manifest: MurcottdMigrationManifest,
  blobRoot: string
): MurcottdMigrationManifest {
  const ref = manifest.payload.dormantState?.automationRunHistory
  if (!ref) {
    return manifest
  }
  const descriptor = murcottdMigrationAutomationRunHistoryBlob(ref)
  return withMurcottdMigrationAutomationRunHistory(
    manifest,
    readMurcottdMigrationBlob(manifest, blobRoot, descriptor).toString('utf8')
  )
}
