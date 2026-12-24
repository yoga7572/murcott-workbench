import { readFile, rm } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { errorMessage } from '../../../shared/errors/error-message'
import { MURCOTTD_NODE_RUNTIME_MARKER_FILENAME } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import {
  MURCOTTD_REMOTE_DIRNAME,
  MURCOTTD_TARBALL_CORE_ARTIFACTS,
  murcottdCandidateAwaitsCommit,
  murcottdPendingActivationPath,
  parseMurcottdPendingActivationIntent
} from '../../../shared/remote-runtime/serve-supervisor/murcottd-supervised-update-handoff'
import { canonicalPath } from '../../filesystem/nearest-existing-realpath'
import { daemonRuntimeDirFor } from '../../daemon/endpoint/publication/daemon-runtime-dir'
import { listLiveDaemonGenerations } from '../../daemon/launch/daemon-generation-liveness'
import { readMurcottdActivationRecordStrict } from '../../managed-server/activation/murcottd-activation-record-store'
import type { MurcottdDaemonProtocolFacts } from '../../managed-server/activation/murcottd-daemon-protocol-crossing'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import { createLocalMurcottdHostTransport } from '../../managed-server/install/murcottd-local-host-transport'
import { readRemoteMurcottdBuildHash } from '../../managed-server/install/murcottd-remote-build-hash'
import { gcOldMurcottdVersions } from '../../managed-server/install/murcottd-remote-gc'
import { installMurcottdBundle } from '../../managed-server/install/murcottd-remote-install'
import { preflightInstalledMurcottd } from '../../managed-server/install/murcottd-remote-preflight'
import {
  MURCOTTD_INSTALL_MODEL,
  remoteInstallVersionDirRegex
} from '../../managed-server/install/remote-install-model'
import { gcRemoteNodeRuntimeStore } from '../../managed-server/install/remote-node-runtime-store-gc'
import { computeRemoteInstallDir } from '../../managed-server/install/remote-versioned-install'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { downloadAndExtractMurcottdRelease } from './murcottd-release-archive'
import type { LinuxServerArch, MurcottdReleaseTarget } from './murcottd-release-source'
import { probeMurcottdRemoteStoreWritable } from './murcottd-remote-updater-eligibility'
import { assertMurcottdTerminalRestartSafe } from './murcottd-terminal-restart-safety'

export type StagedMurcottdCandidate = {
  fullVersion: string
  appVersion: string
  buildHash: string
  remoteDir: string
  daemonProtocol: MurcottdDaemonProtocolFacts | null
  liveDaemonProtocols?: readonly number[] | null
}

/** Every work command must observe the cancel, including on a transport the caller built without it. */
function cancellableTransport(
  conn: MurcottdHostTransport | undefined,
  signal: AbortSignal | undefined
): MurcottdHostTransport {
  if (!conn) {
    return createLocalMurcottdHostTransport({ signal })
  }
  return signal && conn.operationSignal !== signal
    ? (conn.withOperationSignal?.(signal) ?? conn)
    : conn
}

type SlotOwner = { version: string } | 'unknown' | 'outside'

/** The slot a path lives in; `unknown` is under the slot store but in no slot, `outside` is elsewhere. */
async function slotVersionOwning(path: string, remoteRoot: string): Promise<SlotOwner> {
  const below = relative(remoteRoot, await canonicalPath(path))
  if (below === '' || below === '..' || below.startsWith(`..${sep}`) || isAbsolute(below)) {
    return below === '' ? 'unknown' : 'outside'
  }
  const version = remoteInstallVersionDirRegex(MURCOTTD_INSTALL_MODEL).exec(
    below.split(sep)[0]
  )?.[1]
  return version ? { version } : 'unknown'
}

async function readSlotRuntimePins(
  userDataPath: string,
  versions: readonly string[],
  signal: AbortSignal | undefined
): Promise<string[]> {
  const pins = new Set<string>()
  for (const version of versions) {
    signal?.throwIfAborted()
    const slotDir = computeRemoteInstallDir(MURCOTTD_INSTALL_MODEL, userDataPath, version, 'posix')
    const sha = await readFile(join(slotDir, MURCOTTD_NODE_RUNTIME_MARKER_FILENAME), {
      encoding: 'utf8',
      signal
    }).catch(() => '')
    signal?.throwIfAborted()
    if (/^[a-f0-9]{64}$/.test(sha.trim())) {
      pins.add(sha.trim())
    }
  }
  return [...pins]
}

export type StandaloneMurcottdGcResult =
  | { state: 'collected' }
  /** Nothing was removed because something live could not be tied to a slot. */
  | { state: 'blocked'; reason: string }

/** The one collector for a standalone profile's slots and runtimes, for staging and after a cutover settles. */
export async function gcStandaloneMurcottdSlots(options: {
  userDataPath: string
  host: RemoteHostPlatform
  /** The serving build's root: a slot, or the base package's murcottd directory. */
  installRoot: string
  /** Slots no record names yet, such as a staged candidate. */
  keepSlotDirs?: readonly string[]
  /** Cancels the collection; lock and claim release still complete. */
  signal?: AbortSignal
  conn?: MurcottdHostTransport
  listDaemonGenerations?: typeof listLiveDaemonGenerations
}): Promise<StandaloneMurcottdGcResult> {
  const { userDataPath, host, signal } = options
  signal?.throwIfAborted()
  const conn = cancellableTransport(options.conn, signal)
  const remoteRoot = await canonicalPath(join(userDataPath, MURCOTTD_REMOTE_DIRNAME))
  const listGenerations = options.listDaemonGenerations ?? listLiveDaemonGenerations
  const blocked = (reason: string): StandaloneMurcottdGcResult => ({ state: 'blocked', reason })
  const generations = await listGenerations(daemonRuntimeDirFor(userDataPath), signal)
  if (!generations) {
    return blocked('a terminal daemon generation could not be identified or proven stopped')
  }
  const pinnedVersions = new Set<string>()
  for (const generation of generations) {
    signal?.throwIfAborted()
    // A daemon keeps running the bundle it started from, long after that slot stops being active or previous.
    const owner = generation.entryPath
      ? await slotVersionOwning(generation.entryPath, remoteRoot)
      : 'unknown'
    if (owner === 'unknown') {
      return blocked(
        `live terminal daemon v${generation.protocolVersion} runs from an unidentified bundle`
      )
    }
    if (owner !== 'outside') {
      pinnedVersions.add(owner.version)
    }
  }
  for (const dir of [options.installRoot, ...(options.keepSlotDirs ?? [])]) {
    signal?.throwIfAborted()
    const owner = await slotVersionOwning(dir, remoteRoot)
    if (owner !== 'unknown' && owner !== 'outside') {
      pinnedVersions.add(owner.version)
    }
  }
  signal?.throwIfAborted()
  let record
  try {
    record = await readMurcottdActivationRecordStrict({
      conn,
      host,
      remoteHome: userDataPath,
      signal
    })
    signal?.throwIfAborted()
    const rawPending = await readFile(murcottdPendingActivationPath(userDataPath), {
      encoding: 'utf8',
      signal
    }).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
    signal?.throwIfAborted()
    const pending = rawPending && parseMurcottdPendingActivationIntent(rawPending)?.candidateVersion
    if (pending) {
      pinnedVersions.add(pending)
    }
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    signal?.throwIfAborted()
    return blocked(errorMessage(error))
  }
  for (const version of [record.active, record.previous]) {
    if (version) {
      pinnedVersions.add(version)
    }
  }
  const extraPinnedVersions = [...pinnedVersions]
  const nodeRuntimePins = await readSlotRuntimePins(userDataPath, extraPinnedVersions, signal)
  await gcOldMurcottdVersions({
    conn,
    host,
    remoteHome: userDataPath,
    currentDirAbsPath: options.installRoot,
    record,
    extraPinnedVersions,
    nodeRuntimePins,
    removeIncomplete: true,
    signal
  })
  // With no slot left to name a runtime, the store still sweeps what nothing references.
  if (nodeRuntimePins.length === 0) {
    await gcRemoteNodeRuntimeStore(conn, host, userDataPath, { currentPins: [], signal })
  }
  signal?.throwIfAborted()
  return { state: 'collected' }
}

export async function stageAndPreflightMurcottdRelease(options: {
  userDataPath: string
  installRoot: string
  arch: LinuxServerArch
  host: RemoteHostPlatform
  release: MurcottdReleaseTarget
  /** Cancels download, install, preflight and cleanup work; owned locks are still released. */
  signal?: AbortSignal
  downloadRelease?: typeof downloadAndExtractMurcottdRelease
  conn?: MurcottdHostTransport
  installBundle?: typeof installMurcottdBundle
  preflight?: typeof preflightInstalledMurcottd
  readBuildHash?: typeof readRemoteMurcottdBuildHash
  collectTerminalCensus?: () => Promise<MurcottdTerminalCensus>
  gcUnpinnedSlots?: typeof gcStandaloneMurcottdSlots
  onPercent: (percent: number) => void
}): Promise<StagedMurcottdCandidate> {
  const { signal } = options
  if (!(await probeMurcottdRemoteStoreWritable(options.userDataPath, signal))) {
    throw new Error('Update storage directory is not writable.')
  }
  const serverTarget = options.arch === 'arm64' ? 'linux-arm64-glibc' : 'linux-x64-glibc'
  const downloadRelease = options.downloadRelease ?? downloadAndExtractMurcottdRelease
  const installBundle = options.installBundle ?? installMurcottdBundle
  const preflightSlot = options.preflight ?? preflightInstalledMurcottd
  const readBuildHash = options.readBuildHash ?? readRemoteMurcottdBuildHash
  const gcSlots = options.gcUnpinnedSlots ?? gcStandaloneMurcottdSlots
  const conn = cancellableTransport(options.conn, signal)
  let stagingDir: string | null = null
  let installedSlotDir: string | null = null

  try {
    const extracted = await downloadRelease({
      userDataPath: options.userDataPath,
      release: options.release,
      signal,
      onProgress: (percent) => options.onPercent(Math.min(90, percent))
    })
    stagingDir = extracted.stagingDir
    if (compareAppVersions(extracted.appVersion, options.release.version) !== 0) {
      throw new Error(
        `Downloaded archive version (${extracted.appVersion}) does not match requested release (${options.release.version}).`
      )
    }
    if (extracted.runtime !== 'node') {
      throw new Error(
        `Update ${options.release.version} cannot be applied automatically because that release uses an unsupported server runtime. Update this server manually.`
      )
    }
    options.onPercent(92)
    const remoteDir = computeRemoteInstallDir(
      MURCOTTD_INSTALL_MODEL,
      options.userDataPath,
      extracted.fullVersion,
      'posix'
    )
    installedSlotDir = remoteDir
    await installBundle(
      {
        conn,
        host: options.host,
        localMurcottdDir: extracted.murcottdDir,
        target: serverTarget,
        nodeRuntimeArchive: () => Promise.reject(new Error('Bundled Node runtime required.')),
        bundledNodeExecutablePath: extracted.bundledNodeExecutablePath,
        expectedNodeSha256: extracted.nodeSha256,
        expectedNodeVersion: extracted.nodeVersion,
        requiredArtifacts: MURCOTTD_TARBALL_CORE_ARTIFACTS,
        skipExecutableChmod: true,
        signal
      },
      extracted.fullVersion,
      remoteDir
    )
    options.onPercent(96)
    const preflight = await preflightSlot({
      conn,
      host: options.host,
      remoteInstallDir: remoteDir,
      probeDaemonsUnder: options.userDataPath,
      fullVersion: extracted.fullVersion,
      expectedRuntimeIdentity: { runtime: 'node', runtimeVersion: extracted.nodeVersion },
      recordStartupQualification: true,
      signal
    })
    // Refused here, while the incumbent still serves: this build would not wait for the cutover's commit.
    if (!murcottdCandidateAwaitsCommit(preflight.candidateCommit)) {
      throw new Error(
        `Update ${options.release.version} cannot be applied automatically because that release does not support supervised updates. Update this server manually.`
      )
    }
    const candidateDaemonProtocol = preflight.daemonProtocol ?? null
    await assertMurcottdTerminalRestartSafe({
      targetVersion: options.release.version,
      candidateDaemonProtocol,
      hostDaemonProtocols: preflight.liveDaemonProtocols,
      collectTerminalCensus: options.collectTerminalCensus,
      signal
    })
    const buildHash = await readBuildHash({ conn, host: options.host, signal }, remoteDir)
    signal?.throwIfAborted()
    return {
      fullVersion: extracted.fullVersion,
      appVersion: extracted.appVersion,
      buildHash,
      remoteDir,
      daemonProtocol: candidateDaemonProtocol,
      liveDaemonProtocols: preflight.liveDaemonProtocols
    }
  } catch (error) {
    if (installedSlotDir) {
      // The refused slot is unpinned here; a cancelled pass does nothing and a later one collects it.
      await gcSlots({
        userDataPath: options.userDataPath,
        host: options.host,
        installRoot: options.installRoot,
        conn,
        signal
      }).catch(() => undefined)
    }
    throw error
  } finally {
    if (stagingDir) {
      await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}
