/** Files the standalone server and its `murcott-shell serve --supervise` parent exchange across a cutover. */
import { join } from 'node:path'
import type { MurcottdHealth } from '../murcottd-distribution/murcottd-health-types'

export const MURCOTTD_REMOTE_DIRNAME = '.murcott-remote'
export const MURCOTTD_PENDING_ACTIVATION_FILENAME = 'murcottd-pending-activation.json'
export const MURCOTTD_UPDATE_NOTICE_FILENAME = 'murcottd-update-notice.json'

/** Version-stable slot files; a newer tarball's full manifest is unknown to an older supervisor. */
export const MURCOTTD_TARBALL_CORE_ARTIFACTS: readonly string[] = [
  'murcottd.js',
  'murcottd-server.js',
  'out/cli/index.js',
  'out/package.json',
  'daemon-entry.js',
  '.version',
  '.runtime-node'
]

/** Version-stable slot files for standalone Bun server tarballs (zero pinned Node). */
export const MURCOTTD_STANDALONE_TARBALL_CORE_ARTIFACTS: readonly string[] = [
  'murcottd',
  'bin/murcott-terminal-host',
  'bin/murcott-sidecar',
  'bin/journal-file-lock',
  'out/cli/index.js',
  'out/package.json',
  'daemon-entry.js',
  '.version',
  '.build-hash'
]

type MurcottdServerTarballIdentity = { appVersion: string; murcottdVersion: string; target: string }

export type MurcottdServerTarballManifest =
  | (MurcottdServerTarballIdentity & { runtime: 'node'; nodeVersion: string })
  | (MurcottdServerTarballIdentity & { runtime: 'standalone-bun' })

export type MurcottdPendingActivationIntent = {
  schemaVersion: 1
  candidateVersion: string
  candidateAppVersion: string
  buildHash: string
  fromVersion: string
  requestedAt: string
  incumbentPid: number
}

/** Left by the supervisor for whichever server runs next, so a client waiting on `targetVersion` learns it failed. */
export type MurcottdUpdateFailureNotice = {
  schemaVersion: 1
  failurePhase: 'install'
  targetVersion: string
  message: string
  failedAt: string
}

export function murcottdPendingActivationPath(userDataPath: string): string {
  return join(userDataPath, MURCOTTD_REMOTE_DIRNAME, MURCOTTD_PENDING_ACTIVATION_FILENAME)
}

export function murcottdUpdateNoticePath(userDataPath: string): string {
  return join(userDataPath, MURCOTTD_REMOTE_DIRNAME, MURCOTTD_UPDATE_NOTICE_FILENAME)
}

/** Parses the tarball's `VERSION` file; null means it is not one this build understands. */
export function parseMurcottdServerTarballManifest(
  raw: string
): MurcottdServerTarballManifest | null {
  const fields = new Map<string, string>()
  for (const line of raw.split(/\r?\n/u)) {
    const match = /^(\S+)\s+(\S.*)$/u.exec(line.trim())
    if (match) {
      // A repeated key is ambiguous about which build this is.
      if (fields.has(match[1])) {
        return null
      }
      fields.set(match[1], match[2].trim())
    }
  }
  const appVersion = fields.get('murcott')
  const murcottdVersion = fields.get('murcottd')
  const target = fields.get('target')
  const nodeVersion = fields.get('node')
  const runtime = fields.get('runtime')
  if (!appVersion || !murcottdVersion || !target) {
    return null
  }
  if (runtime === undefined && nodeVersion) {
    return { runtime: 'node', appVersion, murcottdVersion, target, nodeVersion }
  }
  return runtime === 'standalone-bun' && nodeVersion === undefined
    ? { runtime, appVersion, murcottdVersion, target }
    : null
}

function parseRecord(raw: string): Map<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? new Map(Object.entries(parsed))
      : null
  } catch {
    return null
  }
}

function text(fields: Map<string, unknown>, key: string, pattern = /\S/u): string | null {
  const value = fields.get(key)
  return typeof value === 'string' && pattern.test(value) ? value : null
}

export function parseMurcottdPendingActivationIntent(
  raw: string
): MurcottdPendingActivationIntent | null {
  const fields = parseRecord(raw)
  if (!fields || fields.get('schemaVersion') !== 1) {
    return null
  }
  const candidateVersion = text(fields, 'candidateVersion', /^\d+\.\d+\.\d+\+[a-f0-9]{12}$/u)
  const candidateAppVersion = text(fields, 'candidateAppVersion')
  const buildHash = text(fields, 'buildHash', /^[a-f0-9]{16}$/u)
  const fromVersion = text(fields, 'fromVersion')
  const requestedAt = text(fields, 'requestedAt')
  const incumbentPid = fields.get('incumbentPid')
  if (
    !candidateVersion ||
    !candidateAppVersion ||
    !buildHash ||
    !fromVersion ||
    !requestedAt ||
    typeof incumbentPid !== 'number' ||
    !Number.isSafeInteger(incumbentPid) ||
    incumbentPid <= 0
  ) {
    return null
  }
  return {
    schemaVersion: 1,
    candidateVersion,
    candidateAppVersion,
    buildHash,
    fromVersion,
    requestedAt,
    incumbentPid
  }
}

/** Set on a foreground server child whose supervisor holds its IPC channel: losing it stops the child. */
export const MURCOTT_SERVE_SUPERVISOR_IPC_ENV = 'MURCOTT_SERVE_SUPERVISOR_IPC'
/** Names the cutover a candidate belongs to; it serves nothing until that cutover commits. */
export const MURCOTT_SERVE_CANDIDATE_TXN_ENV = 'MURCOTT_SERVE_CANDIDATE_TXN'
export const MURCOTTD_SUPERVISOR_IPC_VERSION = '1'
const SUPERVISOR_MESSAGE_TYPE = 'murcott:serve-supervisor'

/** What this build's preflight declares about itself as an update candidate. */
export const MURCOTTD_CANDIDATE_COMMIT_PROOF = {
  supervisorIpc: MURCOTTD_SUPERVISOR_IPC_VERSION,
  heldIngress: true
} as const

/** False for a build that would serve, or take agent work, before its cutover commits. */
export function murcottdCandidateAwaitsCommit(
  proof: { supervisorIpc: string; heldIngress: boolean } | undefined
): boolean {
  return proof?.supervisorIpc === MURCOTTD_SUPERVISOR_IPC_VERSION && proof.heldIngress
}

/** What a bound candidate proves privately to its supervisor before any client can see it. */
export type MurcottdCandidateBound = {
  pid: number
  runtimeId: string
  boundEndpoint: string | null
  health: MurcottdHealth
}

/** `arm` lets the candidate take the profile, `bound` reports it, `commit` lets it serve. */
export type MurcottdSupervisorMessage = { type: typeof SUPERVISOR_MESSAGE_TYPE; txn: string } & (
  | { kind: 'arm' | 'commit' }
  | { kind: 'bound'; bound: MurcottdCandidateBound }
)

export function murcottdSupervisorMessage(
  txn: string,
  body: { kind: 'arm' | 'commit' } | { kind: 'bound'; bound: MurcottdCandidateBound }
): MurcottdSupervisorMessage {
  return { type: SUPERVISOR_MESSAGE_TYPE, txn, ...body }
}

/** Null for anything not addressed to this cutover, so a stale or foreign message cannot advance it. */
export function parseMurcottdSupervisorMessage(
  value: unknown,
  txn: string
): MurcottdSupervisorMessage | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const fields = new Map<string, unknown>(Object.entries(value))
  if (fields.get('type') !== SUPERVISOR_MESSAGE_TYPE || fields.get('txn') !== txn) {
    return null
  }
  const kind = fields.get('kind')
  if (kind === 'arm' || kind === 'commit') {
    return murcottdSupervisorMessage(txn, { kind })
  }
  const bound = fields.get('bound')
  if (kind !== 'bound' || typeof bound !== 'object' || bound === null) {
    return null
  }
  const {
    pid,
    runtimeId,
    boundEndpoint,
    health
  }: Partial<Record<keyof MurcottdCandidateBound, unknown>> = bound
  if (
    typeof pid !== 'number' ||
    typeof runtimeId !== 'string' ||
    (boundEndpoint !== null && typeof boundEndpoint !== 'string') ||
    typeof health !== 'object' ||
    health === null
  ) {
    return null
  }
  return murcottdSupervisorMessage(txn, {
    kind: 'bound',
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: evaluateMurcottdActivation validates every health field it trusts before a commit.
    bound: { pid, runtimeId, boundEndpoint, health: health as MurcottdHealth }
  })
}
