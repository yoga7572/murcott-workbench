/** Legacy SSH omits source.kind to preserve signed bytes/digests. Other kinds must set kind and omit sshTargetId:
 * older destinations strip unknown fields, then fail parsing instead of importing a non-SSH source as SSH. */
import type {
  MurcottdMigrationLocalWslManifestSource,
  MurcottdMigrationManifestSource,
  MurcottdMigrationSshManifestSource
} from './murcottd-migration-manifest'
import { MURCOTTD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY } from '../remote-runtime/protocol/murcottd-runtime-capabilities'

export const MURCOTTD_MIGRATION_SSH_RELAY_SOURCE_KIND = 'ssh-relay' as const

/** Non-SSH kinds and the destination capability that proves a destination parses each one. */
export const MURCOTTD_MIGRATION_SOURCE_KIND_CAPABILITIES = {
  'local-wsl': MURCOTTD_MIGRATION_LOCAL_WSL_SOURCE_RUNTIME_CAPABILITY
} as const

export type MurcottdMigrationNonSshSourceKind =
  keyof typeof MURCOTTD_MIGRATION_SOURCE_KIND_CAPABILITIES
export type MurcottdMigrationSourceKind =
  | typeof MURCOTTD_MIGRATION_SSH_RELAY_SOURCE_KIND
  | MurcottdMigrationNonSshSourceKind

export const MURCOTTD_MIGRATION_SOURCE_KIND_UNKNOWN = 'murcottd_migration_source_kind_unknown'

/** A manifest source as it travels: this build may not know every field a newer peer signed. */
export type MurcottdMigrationWireSource = Readonly<Record<string, unknown>>

export function murcottdMigrationManifestSourceKind(
  source: MurcottdMigrationWireSource
): MurcottdMigrationSourceKind {
  if (source.kind === undefined) {
    return MURCOTTD_MIGRATION_SSH_RELAY_SOURCE_KIND
  }
  // An explicit 'ssh-relay' is refused too: SSH has exactly one encoding, so one digest.
  if (isNonSshSourceKind(source.kind)) {
    return source.kind
  }
  throw new Error(MURCOTTD_MIGRATION_SOURCE_KIND_UNKNOWN)
}

function isNonSshSourceKind(kind: unknown): kind is MurcottdMigrationNonSshSourceKind {
  return (
    typeof kind === 'string' && Object.hasOwn(MURCOTTD_MIGRATION_SOURCE_KIND_CAPABILITIES, kind)
  )
}

/** The capability a destination must advertise before it may see this source; null for SSH. */
export function requiredMurcottdMigrationSourceCapability(
  source: MurcottdMigrationWireSource
): string | null {
  const kind = murcottdMigrationManifestSourceKind(source)
  return kind === MURCOTTD_MIGRATION_SSH_RELAY_SOURCE_KIND
    ? null
    : MURCOTTD_MIGRATION_SOURCE_KIND_CAPABILITIES[kind]
}

export function isMurcottdMigrationLocalWslSource(
  source: MurcottdMigrationManifestSource
): source is MurcottdMigrationLocalWslManifestSource {
  return 'kind' in source && source.kind === 'local-wsl'
}

/** For the SSH conversion's own steps: a WSL manifest reaching them is a bug, never a fallback. */
export function requireMurcottdMigrationSshSource(
  source: MurcottdMigrationManifestSource
): MurcottdMigrationSshManifestSource {
  if (isMurcottdMigrationLocalWslSource(source)) {
    throw new Error('murcottd_migration_source_not_ssh')
  }
  return source
}
