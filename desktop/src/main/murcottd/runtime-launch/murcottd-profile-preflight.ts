import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { preflightProfileStateRuntime } from '../../persistence/profile-state/startup/profile-state-runtime-preflight'
import {
  MURCOTTD_RECORD_STARTUP_QUALIFICATION_ENV,
  MURCOTTD_STARTUP_PREFLIGHT_FLAG,
  MURCOTTD_PROFILE_PREFLIGHT_TIMEOUT_MS,
  parseMurcottdProfilePreflight,
  murcottdProfilePreflightResponseSchema,
  type MurcottdPreflightRuntimeIdentity,
  type MurcottdProfilePreflightResponse
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-profile-preflight'
import { readMurcottdArtifactIdentity } from '../artifact-slots/murcottd-artifact-identity'
import { MURCOTTD_EXIT_CONFIGURATION } from '../serve-startup/murcottd-configuration-exit'
import {
  MURCOTTD_SERVER_ENTRY_FILENAME,
  MURCOTTD_VERSION_FILENAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_CANDIDATE_COMMIT_PROOF } from '../../../shared/remote-runtime/serve-supervisor/murcottd-supervised-update-handoff'
import { MURCOTTD_NODE_RUNTIME_IDENTITY } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-node-runtime-identity'
import { isBunCompiledExecutable } from '../../../shared/runtime/bun-compiled-executable'
import { deleteEnvKeys } from '../../../shared/runtime/install-sibling-require'
import { runProcess } from '@murcott/process-host'
import { preflightMurcottdNativeRuntime } from '../native-runtime/murcottd-runtime-native-preflight'
import { murcottdCompileCacheEnv } from './murcottd-compile-cache'
import {
  consumeMurcottdStartupQualification,
  discardMurcottdStartupQualification,
  isQualifiableMurcottdSlot,
  murcottdStartupQualificationKey,
  murcottdStartupQualificationUnchangedBy,
  recordMurcottdStartupQualification
} from './murcottd-startup-qualification'
import {
  isRunningAsBundledMurcottdRuntime,
  MurcottdBundledRuntimeError,
  resolveBundledMurcottdSlot
} from './murcottd-bundled-runtime'

let pendingQualification: { directory: string; key: string } | null = null
// The last marker write; recording fails open, so it never rejects.
let markerRecording: Promise<void> = Promise.resolve()

/** Qualify packaged startup before touching profile indexes, data-root locks or imports. */
export async function preflightBundledMurcottdStartup(): Promise<boolean> {
  const directory = resolveBundledMurcottdSlot()
  if (!isRunningAsBundledMurcottdRuntime(directory)) {
    return false
  }
  const identity = await readInstalledVersion(directory)
  // Windows' child also proves the process identity table, which depends on host services.
  const key =
    process.platform === 'win32' || !(await isQualifiableMurcottdSlot(directory))
      ? null
      : await murcottdStartupQualificationKey(directory, identity).catch(() => null)
  if (key && (await consumeMurcottdStartupQualification(directory, key))) {
    pendingQualification = { directory, key }
    return true
  }
  try {
    await runStartupPreflightChild(directory, identity)
  } catch (error) {
    if (key) {
      await discardMurcottdStartupQualification(directory)
    }
    throw error
  }
  pendingQualification = key ? { directory, key } : null
  return false
}

/** node-pty failed to load at spawn: the next launch must re-probe and report why. */
export async function discardBundledMurcottdStartupQualification(): Promise<void> {
  pendingQualification = null
  // A record still renaming its marker into place would recreate it after an earlier unlink.
  await markerRecording
  const directory = resolveBundledMurcottdSlot()
  if (process.platform !== 'win32' && (await isQualifiableMurcottdSlot(directory))) {
    await discardMurcottdStartupQualification(directory)
  }
}

/** A launch whose node-pty probe did not pass must not let the next one skip either probe. */
export function forgetBundledMurcottdStartupQualification(): void {
  pendingQualification = null
}

function currentMurcottdPreflightRuntimeIdentity(): MurcottdPreflightRuntimeIdentity {
  return isBunCompiledExecutable()
    ? { runtime: 'bun', runtimeVersion: process.versions.bun ?? process.versions.node }
    : MURCOTTD_NODE_RUNTIME_IDENTITY
}

async function runStartupPreflightChild(directory: string, identity: string): Promise<void> {
  const nonce = randomUUID()
  const compiled = isBunCompiledExecutable()
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    MURCOTT_BACKGROUND_LAUNCH: '1',
    ...murcottdCompileCacheEnv(directory)
  }
  if (compiled) {
    deleteEnvKeys(env, ['BUN_BE_BUN', 'BUN_OPTIONS'])
  }
  // Keep disposable SQLite ownership and native state out of the serving process.
  const result = await runProcess({
    program: process.execPath,
    args: compiled
      ? [MURCOTTD_STARTUP_PREFLIGHT_FLAG, nonce]
      : [join(directory, MURCOTTD_SERVER_ENTRY_FILENAME), MURCOTTD_STARTUP_PREFLIGHT_FLAG, nonce],
    // Reuse the serving runtime code cache for this identical bundle.
    env,
    timeoutMs: MURCOTTD_PROFILE_PREFLIGHT_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024,
    terminationBarrier: true
  })
  if (result.code !== 0 || result.timedOut || result.outputTruncated) {
    const Failure =
      result.code === MURCOTTD_EXIT_CONFIGURATION ? MurcottdBundledRuntimeError : Error
    throw new Failure(`The bundled Murcott runtime failed readiness: ${result.stderr}`)
  }
  try {
    parseMurcottdProfilePreflight(
      result.stdout,
      nonce,
      currentMurcottdPreflightRuntimeIdentity(),
      identity
    )
  } catch (cause) {
    throw new MurcottdBundledRuntimeError(
      'The bundled runtime returned invalid readiness identity',
      {
        cause
      }
    )
  }
}

/** Call once readiness is published: only a launch that got there lets the next one skip. */
export async function confirmBundledMurcottdStartupQualified(): Promise<void> {
  const qualified = pendingQualification
  pendingQualification = null
  if (qualified) {
    markerRecording = recordMurcottdStartupQualification(qualified.directory, qualified.key)
    await markerRecording
  }
}

export async function runMurcottdProfilePreflight(
  nonce: string | undefined,
  options: { nativeFeatures?: boolean; servedUserDataPath?: string } = {}
): Promise<void> {
  const checkedNonce = z.string().uuid().parse(nonce)
  const directory = resolveBundledMurcottdSlot()
  // Host Node rollback launchers do not serve the bundled slot.
  const bundled = isRunningAsBundledMurcottdRuntime(directory)
  const fullCheck = async () => {
    let artifactVersion: string
    try {
      artifactVersion = await readMurcottdArtifactIdentity(directory)
    } catch (cause) {
      throw new MurcottdBundledRuntimeError(
        'The bundled Murcott artifacts are incomplete or altered',
        {
          cause
        }
      )
    }
    const result = await preflightProfileStateRuntime()
    if (bundled) {
      await preflightMurcottdNativeRuntime(options)
    }
    return { artifactVersion, result }
  }
  // A stager asks the candidate itself to vouch for the slot it just fully checked.
  const installed =
    options.nativeFeatures === true &&
    process.env[MURCOTTD_RECORD_STARTUP_QUALIFICATION_ENV] === '1' &&
    process.platform !== 'win32' &&
    (await isQualifiableMurcottdSlot(directory)) &&
    bundled
      ? await readInstalledVersion(directory)
      : null
  const { value, key } =
    installed === null
      ? { value: await fullCheck(), key: null }
      : await murcottdStartupQualificationUnchangedBy(directory, installed, fullCheck)
  const { artifactVersion, result } = value
  const startupQualified = key !== null && artifactVersion === installed
  if (startupQualified) {
    await recordMurcottdStartupQualification(directory, key)
  }
  const runtimeIdentity = isBunCompiledExecutable()
    ? { runtime: 'bun' as const, runtimeVersion: process.versions.bun ?? process.versions.node }
    : { runtime: 'node' as const, runtimeVersion: process.versions.node }
  const servedDaemonProbe =
    options.servedUserDataPath === undefined
      ? null
      : await readServedDaemonProbe(options.servedUserDataPath)
  const response: MurcottdProfilePreflightResponse = {
    type: 'murcott_profile_state_ready',
    nonce: checkedNonce,
    ...runtimeIdentity,
    artifactVersion,
    ...result,
    ...(servedDaemonProbe === null ? {} : servedDaemonProbe),
    candidateCommit: MURCOTTD_CANDIDATE_COMMIT_PROOF,
    ...(startupQualified ? { startupQualified } : {})
  }
  console.log(JSON.stringify(response))
}

/** The served data root, never this probe's own, decides which daemons a restart must reach. */
async function readServedDaemonProbe(servedUserDataPath: string): Promise<{
  liveDaemonProtocols: number[] | null
  daemonProtocol?: { protocolVersion: number; previousProtocolVersions: number[] }
}> {
  // A failed probe leaves the crossing unverifiable; it must not fail the candidate itself.
  try {
    // Import lazily: startup preflight loads this module and needs no daemon code.
    const [{ listLiveDaemonProtocols }, { daemonRuntimeDirFor }, protocol] = await Promise.all([
      import('../../daemon/launch/daemon-generation-liveness'),
      import('../../daemon/endpoint/publication/daemon-runtime-dir'),
      import('../../daemon/protocol/daemon-protocol-version')
    ])
    const daemonProtocol = {
      protocolVersion: protocol.PROTOCOL_VERSION,
      previousProtocolVersions: [...protocol.PREVIOUS_DAEMON_PROTOCOL_VERSIONS]
    }
    const liveDaemonProtocols = await listLiveDaemonProtocols(
      daemonRuntimeDirFor(servedUserDataPath),
      [protocol.PROTOCOL_VERSION, ...protocol.PREVIOUS_DAEMON_PROTOCOL_VERSIONS]
    ).catch(() => null)
    return { liveDaemonProtocols, daemonProtocol }
  } catch {
    return { liveDaemonProtocols: null }
  }
}

async function readInstalledVersion(directory: string): Promise<string> {
  try {
    return murcottdProfilePreflightResponseSchema.shape.artifactVersion.parse(
      (await readFile(join(directory, MURCOTTD_VERSION_FILENAME), 'utf8')).trim()
    )
  } catch (cause) {
    throw new MurcottdBundledRuntimeError(
      'The installed Murcott artifact version is missing or invalid',
      {
        cause
      }
    )
  }
}
