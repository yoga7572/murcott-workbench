import { createHash, randomUUID } from 'node:crypto'

import {
  MURCOTTD_MIGRATION_MANIFEST_VERSION,
  parseMurcottdMigrationManifest
} from '../../../../../shared/murcottd-migration/murcottd-migration-manifest-validation'

import type {
  MurcottdMigrationCatalogPayload,
  MurcottdMigrationManifest
} from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'

import {
  MURCOTTD_MIGRATION_BLOB_KIND_CONTRACTS,
  type MurcottdMigrationBlobDescriptor
} from '../../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'

import {
  murcottdMigrationAutomationRunHistoryBlob,
  serializeMurcottdMigrationAutomationRunHistory,
  withMurcottdMigrationAutomationRunHistory
} from '../../../../../shared/murcottd-migration/murcottd-migration-automation-run-history'

import type { SshTarget } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type { Store } from '../../../loading-store/store'
import { collectMurcottdMigrationSourceCatalog } from './murcottd-source-catalog'
import { computeMurcottdMigrationManifestSha256 } from '../../../../murcottd/migration/murcottd-migration-manifest-digest'
import {
  IDENTITY_MURCOTTD_MIGRATION_PATH_REWRITER,
  rewriteMurcottdMigrationPayloadPaths,
  type MurcottdMigrationPathRewriter
} from '../../path-rewrite/murcottd-migration-path-rewrite'

import {
  MURCOTTD_MIGRATION_MANIFEST_TOO_LARGE,
  describeOversizedMurcottdMigrationPayload
} from '../../../../managed-server/migration/catalog/murcottd-migration-payload-capacity'

import { formatFileSize } from '../../../../../shared/text/format-bytes'

import { hasDormantState } from '../dormancy/murcottd-migration-dormant-state'

export type MurcottdMigrationExportStore = Pick<
  Store,
  | 'collectMurcottdMigrationSourceDormantState'
  | 'getFolderWorkspaces'
  | 'getProjectGroups'
  | 'getRepos'
> & {
  /** Groups the server's record wins for: still read for row ownership, never exported. */
  serverOwnedProjectGroupIds?: ReadonlySet<string>
}

export type MurcottdMigrationManifestExportOptions = {
  migrationId?: string
  now?: () => Date
  destinationEnvironmentId?: string
  onlyCatalog?: MurcottdMigrationCatalogIds
  /** Maps source paths to destination paths before signing; identity for an SSH host. */
  rewrite?: MurcottdMigrationPathRewriter
  /** Re-export a journal written before run history moved out of the manifest, as it was signed. */
  inlineAutomationRuns?: boolean
}

export type MurcottdMigrationExportedBlob = {
  descriptor: MurcottdMigrationBlobDescriptor
  bytes: Buffer
}

export type MurcottdMigrationManifestExport = {
  manifest: MurcottdMigrationManifest
  /** The bytes of every blob the manifest names. */
  blobs: MurcottdMigrationExportedBlob[]
}

export function createMurcottdMigrationManifest(
  store: MurcottdMigrationExportStore,
  target: SshTarget,
  options: MurcottdMigrationManifestExportOptions = {}
): MurcottdMigrationManifest {
  return exportMurcottdMigrationManifest(store, target, options).manifest
}

export function exportMurcottdMigrationManifest(
  store: MurcottdMigrationExportStore,
  target: SshTarget,
  options: MurcottdMigrationManifestExportOptions = {}
): MurcottdMigrationManifestExport {
  const rewrite = options.rewrite ?? IDENTITY_MURCOTTD_MIGRATION_PATH_REWRITER
  const collected = restrictCatalog(
    collectMurcottdMigrationSourceCatalog(store, target),
    options.onlyCatalog
  )
  const serverOwned = store.serverOwnedProjectGroupIds
  const sourcePayload = serverOwned
    ? {
        ...collected,
        projectGroups: collected.projectGroups.filter((group) => !serverOwned.has(group.id))
      }
    : collected
  const source = {
    sshTargetId: target.id,
    sshTargetGeneration: target.generation ?? null,
    targetLabel: target.label
  }
  const dormantState = store.collectMurcottdMigrationSourceDormantState(
    source,
    sourcePayload,
    options.destinationEnvironmentId
  )
  // Select dormant state using source identities before rewriting destination paths.
  const rewritten = rewriteMurcottdMigrationPayloadPaths(
    { ...sourcePayload, ...(hasDormantState(dormantState) ? { dormantState } : {}) },
    rewrite
  )
  const { payload, runHistory } = options.inlineAutomationRuns
    ? { payload: rewritten, runHistory: null }
    : moveAutomationRunsToBlob(rewritten)
  const unsigned = {
    version: MURCOTTD_MIGRATION_MANIFEST_VERSION,
    migrationId: options.migrationId ?? randomUUID(),
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
    source,
    payload,
    ...(options.destinationEnvironmentId
      ? { destinationEnvironmentId: options.destinationEnvironmentId }
      : {})
  }
  try {
    // Sign what the journal and the host read back: the parsed form (the parser keeps only the fields
    // it knows) of the JSON (a value with toJSON serializes differently), never the live objects.
    const { manifestSha256: _unsigned, ...normalized } = parseMurcottdMigrationManifest({
      ...JSON.parse(JSON.stringify(unsigned)),
      manifestSha256: UNSIGNED_DIGEST
    })
    if (runHistory) {
      // Refuse here what the destination's commit would refuse, while nothing is fenced.
      withMurcottdMigrationAutomationRunHistory(normalized, runHistory.bytes.toString('utf8'))
    }
    return {
      manifest: {
        ...normalized,
        manifestSha256: computeMurcottdMigrationManifestSha256(normalized)
      },
      blobs: runHistory ? [runHistory] : []
    }
  } catch (error) {
    if (error instanceof Error && error.message === MURCOTTD_MIGRATION_MANIFEST_TOO_LARGE) {
      throw new Error(describeOversizedMurcottdMigrationPayload(payload))
    }
    throw error
  }
}

/** Run history scales with every run ever kept, so it travels beside the manifest, never in it. */
function moveAutomationRunsToBlob(payload: MurcottdMigrationCatalogPayload): {
  payload: MurcottdMigrationCatalogPayload
  runHistory: MurcottdMigrationExportedBlob | null
} {
  if (!payload.dormantState?.automationRuns?.length) {
    return { payload, runHistory: null }
  }
  const { automationRuns, ...dormantState } = payload.dormantState
  // The JSON round trip matches what the manifest's own normalization keeps.
  const bytes = Buffer.from(
    serializeMurcottdMigrationAutomationRunHistory(JSON.parse(JSON.stringify(automationRuns))),
    'utf8'
  )
  const maxBytes = MURCOTTD_MIGRATION_BLOB_KIND_CONTRACTS['automation-run-history'].maxBytes
  if (bytes.length > maxBytes) {
    throw new Error(
      `This SSH host's automation run history is too large to move to its Murcott server ` +
        `(${formatFileSize(bytes.length, 'up')}, limit ${formatFileSize(maxBytes, 'down')}). ` +
        `Delete automations you no longer need from this host's projects; their run history goes ` +
        `with them. Then reconnect. ` +
        `(murcottd_migration_automation_run_history_too_large)`
    )
  }
  const ref = { sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length }
  return {
    payload: {
      ...payload,
      dormantState: { ...dormantState, automationRunHistory: ref }
    },
    runHistory: { descriptor: murcottdMigrationAutomationRunHistoryBlob(ref), bytes }
  }
}

const UNSIGNED_DIGEST = '0'.repeat(64)

export type MurcottdMigrationCatalogIds = {
  repositoryIds: ReadonlySet<string>
  folderWorkspaceIds: ReadonlySet<string>
  projectGroupIds: ReadonlySet<string>
}

export function murcottdMigrationCatalogIds(
  payloads: readonly MurcottdMigrationCatalogPayload[]
): MurcottdMigrationCatalogIds {
  return {
    repositoryIds: new Set(payloads.flatMap((p) => p.repositories.map((row) => row.id))),
    folderWorkspaceIds: new Set(payloads.flatMap((p) => p.folderWorkspaces.map((row) => row.id))),
    projectGroupIds: new Set(payloads.flatMap((p) => p.projectGroups.map((row) => row.id)))
  }
}

function restrictCatalog(
  payload: MurcottdMigrationCatalogPayload,
  ids: MurcottdMigrationCatalogIds | undefined
): MurcottdMigrationCatalogPayload {
  if (!ids) {
    return payload
  }
  return {
    repositories: payload.repositories.filter((row) => ids.repositoryIds.has(row.id)),
    folderWorkspaces: payload.folderWorkspaces.filter((row) => ids.folderWorkspaceIds.has(row.id)),
    projectGroups: payload.projectGroups.filter((row) => ids.projectGroupIds.has(row.id))
  }
}
