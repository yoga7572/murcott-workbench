import { hasModernAutomationLaunchSetup } from '../../../../shared/automations/launch/automation-launch-setup'
import { automationCanonicalLaunchSetup } from '../../../../shared/automations/launch/automation-canonical-launch-setup'
import { AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY } from '../../../../shared/automations/automation-runtime-capabilities'
import {
  parseMurcottdMigrationCatalogAbortResult,
  parseMurcottdMigrationCatalogState
} from '../../../../shared/murcottd-migration/murcottd-migration-catalog-state'

import type {
  MurcottdMigrationCatalogAbortResult,
  MurcottdMigrationCatalogState,
  MurcottdMigrationManifest
} from '../../../../shared/murcottd-migration/murcottd-migration-manifest'

import {
  findUnsupportedMigrationBlobKind,
  murcottdMigrationBlobKindUnsupportedBlocker
} from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'

import type { MurcottdMigrationBlobDescriptor } from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import { murcottdMigrationManifestBlobs } from '../../../../shared/murcottd-migration/murcottd-migration-automation-run-history'
import { parsePairingCode } from '../../../../shared/remote-runtime/pairing/pairing'
import { assertMurcottdMigrationRequestFits } from './murcottd-migration-request-budget'
import { hasExtraAgentArgs } from '../../../../shared/agent-launch/startup/automation-extra-agent-args'
import { requiredMurcottdMigrationSourceCapability } from '../../../../shared/murcottd-migration/murcottd-migration-source-kind'
import type { CatalogRequestOptions } from './murcottd-migration-request'
import { sendSupportedMigrationRequest } from './murcottd-migration-request'

type MurcottdCatalogMigrationOperation = 'abort' | 'commit' | 'stage' | 'state'

const METHOD_BY_OPERATION: Record<MurcottdCatalogMigrationOperation, string> = {
  abort: 'murcottd.migration.abortCatalog',
  commit: 'murcottd.migration.commitCatalog',
  stage: 'murcottd.migration.stageCatalog',
  state: 'murcottd.migration.catalogState'
}

export function stageRemoteMurcottdMigrationCatalog(
  pairingCode: string,
  manifest: MurcottdMigrationManifest,
  options: CatalogRequestOptions = {}
): Promise<MurcottdMigrationCatalogState> {
  return requestCatalogState(pairingCode, 'stage', manifest, options)
}

/** Expected blobs make the destination refuse incomplete commits. */
export async function commitRemoteMurcottdMigrationCatalog(
  pairingCode: string,
  manifest: MurcottdMigrationManifest,
  options: CatalogRequestOptions & {
    expectedBlobs?: readonly MurcottdMigrationBlobDescriptor[]
  } = {}
): Promise<MurcottdMigrationCatalogState> {
  const result = await request(pairingCode, 'commit', manifest, options, options.expectedBlobs)
  return parseMurcottdMigrationCatalogState(result, manifest)
}

export function readRemoteMurcottdMigrationCatalogState(
  pairingCode: string,
  manifest: MurcottdMigrationManifest,
  options: CatalogRequestOptions = {}
): Promise<MurcottdMigrationCatalogState> {
  return requestCatalogState(pairingCode, 'state', manifest, options)
}

export async function abortRemoteMurcottdMigrationCatalog(
  pairingCode: string,
  manifest: MurcottdMigrationManifest,
  options: CatalogRequestOptions = {}
): Promise<MurcottdMigrationCatalogAbortResult> {
  const result = await request(pairingCode, 'abort', manifest, options)
  const parsed = parseMurcottdMigrationCatalogAbortResult(result, manifest)
  // Older already-absent replies prove no durability, unlike real aborts.
  if (parsed.state === 'absent' && !parsed.aborted && parsed.durableAbsent !== true) {
    throw new Error('murcottd_migration_abort_durability_unverifiable:destination_update_required')
  }
  return parsed
}

async function requestCatalogState(
  pairingCode: string,
  operation: Exclude<MurcottdCatalogMigrationOperation, 'abort'>,
  manifest: MurcottdMigrationManifest,
  options: CatalogRequestOptions
): Promise<MurcottdMigrationCatalogState> {
  const result = await request(pairingCode, operation, manifest, options)
  return parseMurcottdMigrationCatalogState(result, manifest)
}

async function request(
  pairingCode: string,
  operation: MurcottdCatalogMigrationOperation,
  manifest: MurcottdMigrationManifest,
  options: CatalogRequestOptions,
  expectedBlobs: readonly MurcottdMigrationBlobDescriptor[] = []
): Promise<unknown> {
  const pairing = parsePairingCode(pairingCode)
  if (!pairing) {
    throw new Error('murcottd_migration_pairing_code_invalid')
  }
  // Preserve exact { manifest } wire shape for blob-free and SSH moves.
  const params = expectedBlobs.length > 0 ? { manifest, expectedBlobs } : { manifest }
  // Validation-size limits can exceed sealed-frame capacity; reject before the host closes the socket.
  assertMurcottdMigrationRequestFits(params)
  const imports = operation === 'stage' || operation === 'commit'
  const carriesExtraAgentArgs =
    imports &&
    (manifest.payload.dormantState?.automations ?? []).some((automation) =>
      hasExtraAgentArgs(automation.extraAgentArgs)
    )
  // An older host would drop the blob a manifest names and import without its rows.
  const requiredBlobs = imports
    ? [...expectedBlobs, ...murcottdMigrationManifestBlobs(manifest)]
    : expectedBlobs
  const response = await sendSupportedMigrationRequest(
    pairing,
    METHOD_BY_OPERATION[operation],
    params,
    options,
    carriesExtraAgentArgs,
    // Recheck source capabilities on every operation; older hosts may misparse non-SSH sources.
    requiredMurcottdMigrationSourceCapability(manifest.source),
    // Hosts without blob capability would strip expectedBlobs and commit unchecked.
    (capabilities) => {
      if (
        imports &&
        (manifest.payload.dormantState?.automations ?? []).some((automation) =>
          hasModernAutomationLaunchSetup(automationCanonicalLaunchSetup(automation))
        ) &&
        !capabilities.includes(AUTOMATION_LAUNCH_SETUP_RUNTIME_CAPABILITY)
      ) {
        throw new Error(
          'Update Murcott on the destination host to keep automation agent launch settings.'
        )
      }
      const unsupported = findUnsupportedMigrationBlobKind(requiredBlobs, capabilities)
      if (unsupported) {
        throw new Error(murcottdMigrationBlobKindUnsupportedBlocker(unsupported))
      }
    }
  )
  if (!response.ok) {
    throw new Error(`murcottd_migration_${operation}_failed:${response.error.message}`)
  }
  return response.result
}
