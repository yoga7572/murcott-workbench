/** Activate under a durable host fence/journal only after candidate readiness. Recover the incumbent only with safe profile state; retain changed state/snapshot for explicit recovery. */
import { logMurcottdActivationOutcome } from '../activation/murcottd-activation-outcome-log'
import { join } from 'node:path'
import type { MurcottdHostTransport } from './murcottd-host-transport'
import type { MurcottdUpdateForce } from '../activation/murcottd-update-plan'
import { MURCOTTD_INSTALL_MODEL } from './remote-install-model'
import { computeRemoteInstallDir, readLocalFullVersion } from './remote-versioned-install'
import { readMurcottdActivationRecord } from '../activation/murcottd-activation-record-store'
import type { MurcottdActivationRecord } from '../activation/murcottd-activation-record'
import type { MurcottdActivationVerdict } from '../activation/murcottd-activation-gate'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { installMurcottdBundle } from './murcottd-remote-install'
import type { InstallLockWait } from './remote-install-lock'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { MURCOTTD_STARTUP_READINESS_TIMEOUT_MS } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-profile-preflight'
import { materializeMurcottdArtifact } from '../../murcottd/artifact-slots/murcottd-artifact-materializer'
import { readMurcottdBundleTarget } from './murcottd-deployment-target'
import { resolveMurcottdRuntimeTarget } from '../lifecycle/murcottd-runtime-target'
import {
  murcottdNodeRuntimeInstallOptions,
  type NodeRuntimeDownloadBudget
} from './murcottd-node-runtime-install-options'
import {
  murcottdActivationFenceExists,
  resolveMurcottdActivationReadinessTimeout,
  withMurcottdActivationLock
} from '../activation/murcottd-activation-lock'
import { activateInstalledMurcottd } from '../activation/murcottd-installed-activation'
import { murcottdActivationFenceRefusal } from '../activation/murcottd-activation-fence-hold'

export type MurcottdDeployOptions = {
  conn: MurcottdHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  /** An already assembled bundle; otherwise materialize the packaged template for this host. */
  localMurcottdDir?: string
  /** The bundle's runtime target; read from `localMurcottdDir` or probed when absent. */
  target?: NodeRuntimeTarget
  /** Where the pinned runtime archive is cached; defaults beside the murcottd artifact cache. */
  runtimeCacheRoot?: string
  nodePath: string
  userDataDir: string
  bindHost: string
  port: number
  /** Caller supplies a protocol-aware census; unanswered host evidence must never become zero live terminals. */
  census: MurcottdTerminalCensus
  /** Bind census to its incumbent record; a changed locked record makes earlier counts unverifiable. */
  censusRecord?: MurcottdActivationRecord
  /** WSL only: the record and fence this connect read moments ago; skips the same pre-upload reads. */
  preRead?: { record: MurcottdActivationRecord; fenceOpen: boolean }
  /** WSL only: a same-version deploy skips its fence; the caller's wake re-checks under its own. */
  sameVersionFencedByCaller?: boolean
  /** Recount under fence just before stopping the same incumbent; uploads may outdate initial counts and failures stay unverifiable. */
  recountCensus: () => Promise<MurcottdTerminalCensus>
  /** Best-effort reopen when incumbent keeps serving; admission also expires server-side. */
  releaseIncumbentAdmission: () => Promise<void>
  force?: MurcottdUpdateForce
  /** The Murcott app version activating, recorded so an older client never downgrades the host. */
  appVersion?: string
  /** Reapply version policy under lock because peer activation/stop may land during upload. */
  admitRecord?: (record: MurcottdActivationRecord, candidateVersion: string) => string | null
  readinessTimeoutMs?: number
  /** WSL only; SSH hosts always re-hash the runtime (see `installMurcottdBundle`). */
  recordedNodeRuntimeProbe?: boolean
  /** WSL only: bounded Node runtime downloads; SSH keeps the default timing. */
  nodeRuntimeDownload?: NodeRuntimeDownloadBudget
  /** WSL only: the host is a distro on this machine (see `installMurcottdBundle`). */
  localWslHost?: boolean
  /** Another install holds this version's lock; lets the UI say what the connect waits for. */
  onInstallLockWait?: (wait: InstallLockWait | null) => void
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  signal?: AbortSignal
}

export type MurcottdDeployResult =
  | { outcome: 'installed-and-activated'; fullVersion: string; verdict: MurcottdActivationVerdict }
  | { outcome: 'already-active'; fullVersion: string }
  | {
      outcome: 'installed-not-activated'
      fullVersion: string
      code: string
      reason: string
      /** The candidate's own preflight or launch check failed; a deferral never sets this. */
      startCheckFailed?: true
      /** This deploy uploaded the slot rather than finding it already installed. */
      freshlyInstalled?: true
      /** Full force may pass this uncounted-census deferral once the candidate proves no daemon. */
      forceable?: true
      liveTerminals?: number
    }

export async function deployMurcottd(
  input: MurcottdDeployOptions,
  retryClearedFence = true
): Promise<MurcottdDeployResult> {
  const target =
    input.target ??
    (input.localMurcottdDir
      ? readMurcottdBundleTarget(input.localMurcottdDir)
      : await resolveMurcottdRuntimeTarget(input))
  const runtimeCacheRoot =
    input.runtimeCacheRoot ?? join(getAppEnvironment().getPath('userData'), 'murcottd-artifacts')
  const options = {
    ...input,
    target,
    readinessTimeoutMs: resolveMurcottdActivationReadinessTimeout(
      input.readinessTimeoutMs,
      MURCOTTD_STARTUP_READINESS_TIMEOUT_MS
    ),
    ...murcottdNodeRuntimeInstallOptions(target, runtimeCacheRoot, input),
    localMurcottdDir:
      input.localMurcottdDir ??
      (await materializeMurcottdArtifact(target, { signal: input.signal }))
  }
  const fullVersion = readLocalFullVersion(options.localMurcottdDir)
  const remoteDir = computeRemoteInstallDir(MURCOTTD_INSTALL_MODEL, options.remoteHome, fullVersion)
  const held = async (): Promise<MurcottdDeployResult> => {
    const { cleared, ...refusal } = await murcottdActivationFenceRefusal(options, 'update')
    // Retry one cleared abandoned fence; repeated abandonment must surface to the caller.
    if (cleared && retryClearedFence) {
      return deployMurcottd(
        {
          ...input,
          preRead: undefined,
          sameVersionFencedByCaller: undefined,
          target,
          localMurcottdDir: options.localMurcottdDir
        },
        false
      )
    }
    return { outcome: 'installed-not-activated', fullVersion, ...refusal }
  }
  // Refuse before upload, then re-read both admission inputs under fence.
  const preUploadRecord = options.preRead?.record ?? (await readMurcottdActivationRecord(options))
  const censusRecord = options.censusRecord ?? preUploadRecord
  // An unanswered probe only skips this shortcut; lock acquisition still arbitrates.
  if (
    !options.preRead?.fenceOpen &&
    (await murcottdActivationFenceExists(options).catch(() => false))
  ) {
    return held()
  }

  const installed = await installMurcottdBundle(options, fullVersion, remoteDir)
  if (options.sameVersionFencedByCaller && preUploadRecord.active === fullVersion) {
    return { outcome: 'already-active', fullVersion }
  }

  const result = await logMurcottdActivationOutcome(
    `update to ${fullVersion}`,
    () =>
      withMurcottdActivationLock(
        options,
        (lock) =>
          activateInstalledMurcottd({ ...options, censusRecord }, fullVersion, remoteDir, lock),
        held
      ),
    ['installed-and-activated', 'already-active']
  )
  return installed === 'uploaded' && result.outcome === 'installed-not-activated'
    ? { ...result, freshlyInstalled: true }
    : result
}
