import type { MurcottdMigrationManifest } from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import {
  REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES,
  REMOTE_RUNTIME_REQUEST_ENVELOPE_RESERVE_BYTES
} from '../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { describeOversizedMurcottdMigrationPayload } from './murcottd-migration-payload-capacity'

/** The largest catalog-request params that still fit the host's sealed inbound frame. */
export const MURCOTTD_MIGRATION_REQUEST_PARAMS_BUDGET_BYTES =
  REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES - REMOTE_RUNTIME_REQUEST_ENVELOPE_RESERVE_BYTES

/** Reject oversized manifest requests before fencing: stage/state/full abort would all exceed the sealed frame and close its socket. */
export function assertMurcottdMigrationRequestFits(params: {
  manifest: MurcottdMigrationManifest
}): void {
  if (!murcottdMigrationRequestFits(params)) {
    throw new Error(
      describeOversizedMurcottdMigrationPayload(
        params.manifest.payload,
        MURCOTTD_MIGRATION_REQUEST_PARAMS_BUDGET_BYTES
      )
    )
  }
}

export function murcottdMigrationRequestFits(params: {
  manifest: MurcottdMigrationManifest
}): boolean {
  return (
    Buffer.byteLength(JSON.stringify(params), 'utf8') <=
    MURCOTTD_MIGRATION_REQUEST_PARAMS_BUDGET_BYTES
  )
}
