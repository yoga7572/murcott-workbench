import type { z } from 'zod'
import {
  MurcottdMigrationCatalogParams,
  MurcottdMigrationCatalogReferenceParams,
  MurcottdMigrationCommitCatalogParams
} from '../../../../../shared/rpc-contract/host-management/murcottd-migration-params'
import { parseMurcottdMigrationManifest } from '../../../../../shared/murcottd-migration/murcottd-migration-manifest-validation'
import { MurcottdMigrationSnapshotChunkRequestSchema } from '../../../../../shared/murcottd-migration/murcottd-migration-scrollback'
import { MurcottdMigrationBlobChunkRequestSchema } from '../../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import { assertMurcottdMigrationManifestDigest } from '../../../../murcottd/migration/murcottd-migration-manifest-digest'
import { assertMurcottdMigrationSourceServedHere } from '../../../../murcottd/migration/murcottd-migration-wsl-destination'
import { defineMethod, type RpcContext } from '../../core'

export const MURCOTTD_MIGRATION_METHODS = [
  defineMethod({
    name: 'murcottd.migration.stageCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: MurcottdMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.stageMurcottdMigrationCatalog(migrationManifest(params), {
        signal: context.signal
      })
    }
  }),
  defineMethod({
    name: 'murcottd.migration.commitCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: MurcottdMigrationCommitCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.commitStagedMurcottdMigrationCatalog(migrationManifest(params), {
        signal: context.signal,
        ...(params.expectedBlobs ? { expectedBlobs: params.expectedBlobs } : {})
      })
    }
  }),
  defineMethod({
    name: 'murcottd.migration.stageSnapshotChunk',
    permission: 'host-admin',
    share: 'not-shared',
    params: MurcottdMigrationSnapshotChunkRequestSchema,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.stageMurcottdMigrationSnapshotChunk(params)
    }
  }),
  // A separate method, not a field on stageSnapshotChunk: an older host would strip the field and
  // stage the bytes as a snapshot.
  defineMethod({
    name: 'murcottd.migration.stageBlobChunk',
    permission: 'host-admin',
    share: 'not-shared',
    params: MurcottdMigrationBlobChunkRequestSchema,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.stageMurcottdMigrationBlobChunk(params)
    }
  }),
  defineMethod({
    name: 'murcottd.migration.abortCatalog',
    permission: 'host-admin',
    share: 'not-shared',
    params: MurcottdMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.abortStagedMurcottdMigrationCatalog(migrationManifest(params), {
        signal: context.signal
      })
    }
  }),
  // Why a reference: a source fenced on a manifest no request can carry must still be releasable.
  defineMethod({
    name: 'murcottd.migration.abortCatalogByReference',
    permission: 'host-admin',
    share: 'not-shared',
    params: MurcottdMigrationCatalogReferenceParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.abortStagedMurcottdMigrationCatalogByReference(params, {
        signal: context.signal
      })
    }
  }),
  defineMethod({
    name: 'murcottd.migration.catalogState',
    permission: 'host-admin',
    share: 'not-shared',
    params: MurcottdMigrationCatalogParams,
    handler: async (params, context) => {
      requireMigrationRuntimeClient(context)
      return context.runtime.getMurcottdMigrationCatalogState(migrationManifest(params))
    }
  })
]

function migrationManifest(params: z.infer<typeof MurcottdMigrationCatalogParams>) {
  const manifest = parseMurcottdMigrationManifest(params.manifest)
  // Raw, not parsed: parsing drops fields this host predates, which a newer client signed.
  assertMurcottdMigrationManifestDigest(params.manifest)
  assertMurcottdMigrationSourceServedHere(manifest.source)
  return manifest
}

function requireMigrationRuntimeClient(context: RpcContext): void {
  if (context.clientKind !== 'runtime' || !context.pairedDeviceId) {
    throw new Error('murcottd_migration_runtime_client_required')
  }
}
