import { createHash } from 'node:crypto'
import {
  murcottdMigrationManifestHashInput,
  serializeMurcottdMigrationValue,
  type MurcottdMigrationManifest
} from '../../../shared/murcottd-migration/murcottd-migration-manifest'

export function computeMurcottdMigrationManifestSha256(
  manifest: Omit<MurcottdMigrationManifest, 'manifestSha256'>
): string {
  return createHash('sha256').update(murcottdMigrationManifestHashInput(manifest)).digest('hex')
}

/** Hash the received manifest: unknown fields from newer peers are part of its signature. */
export function assertMurcottdMigrationManifestDigest(manifest: unknown): void {
  if (typeof manifest !== 'object' || manifest === null || Array.isArray(manifest)) {
    throw new Error('murcottd_migration_manifest_invalid')
  }
  const unsigned = Object.fromEntries(
    Object.entries(manifest).filter(([key]) => key !== 'manifestSha256')
  )
  const digest = createHash('sha256')
    .update(serializeMurcottdMigrationValue(unsigned))
    .digest('hex')
  if (!('manifestSha256' in manifest) || digest !== manifest.manifestSha256) {
    throw new Error('murcottd_migration_manifest_digest_mismatch')
  }
}
