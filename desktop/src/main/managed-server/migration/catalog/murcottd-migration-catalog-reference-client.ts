import { parseMurcottdMigrationCatalogReferenceAbortResult } from '../../../../shared/murcottd-migration/murcottd-migration-catalog-state'
import type {
  MurcottdMigrationCatalogReference,
  MurcottdMigrationCatalogReferenceAbortResult
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import { MURCOTTD_MIGRATION_CATALOG_ABORT_BY_REFERENCE_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/murcottd-runtime-capabilities'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  MURCOTTD_MIGRATION_DESTINATION_UNSUPPORTED,
  sendSupportedMigrationRequest,
  type CatalogRequestOptions
} from './murcottd-migration-request'

/** Unlike migration-unsupported, this refusal cannot prove no earlier stage exists. */
export const MURCOTTD_MIGRATION_DESTINATION_ABORT_BY_REFERENCE_UNSUPPORTED =
  'murcottd_migration_destination_abort_by_reference_unsupported:Update Murcott on this host to cancel this move.'

/** Abort by manifest identity when the full request cannot fit the sealed frame. */
export async function abortRemoteMurcottdMigrationCatalogByReference(
  pairingCode: string,
  manifest: MurcottdMigrationCatalogReference,
  options: CatalogRequestOptions = {}
): Promise<MurcottdMigrationCatalogReferenceAbortResult> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('murcottd_migration_pairing_code_invalid')
  }
  let supportsReference = false
  let response: RuntimeRpcResponse<unknown>
  try {
    response = await sendSupportedMigrationRequest(
      pairing,
      'murcottd.migration.abortCatalogByReference',
      { migrationId: manifest.migrationId, manifestSha256: manifest.manifestSha256 },
      options,
      false,
      null,
      (capabilities) => {
        supportsReference = capabilities.includes(
          MURCOTTD_MIGRATION_CATALOG_ABORT_BY_REFERENCE_RUNTIME_CAPABILITY
        )
        if (!supportsReference) {
          throw new Error(MURCOTTD_MIGRATION_DESTINATION_ABORT_BY_REFERENCE_UNSUPPORTED)
        }
      }
    )
  } catch (error) {
    // A missing method on a host that advertised it proves nothing about what it staged.
    if (
      supportsReference &&
      error instanceof Error &&
      error.message === MURCOTTD_MIGRATION_DESTINATION_UNSUPPORTED
    ) {
      throw new Error(MURCOTTD_MIGRATION_DESTINATION_ABORT_BY_REFERENCE_UNSUPPORTED)
    }
    throw error
  }
  if (!response.ok) {
    throw new Error(`murcottd_migration_abort_failed:${response.error.message}`)
  }
  return parseMurcottdMigrationCatalogReferenceAbortResult(response.result, manifest)
}
