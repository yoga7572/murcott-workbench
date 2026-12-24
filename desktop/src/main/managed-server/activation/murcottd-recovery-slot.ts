/** Only positive host evidence proves slot exit. Unanswered probes stay unverifiable and never authorize starting a second slot. */
import type { ServeReadiness } from '../../server/serve-readiness'
import type { MurcottdActivationExpectation } from './murcottd-activation-gate'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import { MURCOTTD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { readRemoteMurcottdBuildHash } from '../install/murcottd-remote-build-hash'
import {
  launchMurcottdSlotAndAwaitReadiness,
  MurcottdActiveReadinessError,
  MurcottdLaunchReadinessError,
  probeActiveMurcottdReadiness
} from './murcottd-active-readiness'
import {
  murcottdLivenessProbeCommand,
  murcottdLivenessProvenExited,
  parseMurcottdLiveness,
  type MurcottdLiveness
} from '../install/murcottd-remote-launch'
import {
  parseMurcottdStopOutcome,
  stopMurcottdCommand,
  type MurcottdStopOutcome
} from '../install/murcottd-remote-process-control'
import {
  execMurcottdRemote,
  type MurcottdRemoteExecTarget
} from '../install/murcottd-remote-runtime-control'
import { murcottdActivationTransactionRoot } from './murcottd-activation-transaction'
import { heldDataRootOwnerFromMurcottdLog } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-startup-failure'
import {
  initialMurcottdActivationAdmissionCommand,
  parseInitialMurcottdActivationAdmission,
  type MurcottdInitialActivationAdmission
} from './murcottd-initial-activation-admission'

export const MURCOTTD_SLOT_STOP_WAIT_SECONDS = 20

export type MurcottdSlotOptions = MurcottdRemoteExecTarget & {
  remoteHome: string
  /** Host Node for legacy slots only; a slot's own runtime marker wins. */
  nodePath: string
  userDataDir: string
  bindHost: string
  port: number
  readinessTimeoutMs?: number
  sleep?: (ms: number) => Promise<void>
}

export type MurcottdSlotIdentity = { version: string; remoteDir: string; buildHash: string }

function expectation(identity: MurcottdSlotIdentity): MurcottdActivationExpectation {
  return { buildHash: identity.buildHash, fullVersion: identity.version }
}

export function murcottdSlotDir(options: MurcottdSlotOptions, version: string): string {
  return computeRemoteInstallDir(MURCOTTD_INSTALL_MODEL, options.remoteHome, version)
}

/** Hash installed bytes so readiness must prove the same build. */
export async function resolveMurcottdSlotIdentity(
  options: MurcottdSlotOptions,
  version: string
): Promise<MurcottdSlotIdentity> {
  const remoteDir = murcottdSlotDir(options, version)
  return { version, remoteDir, buildHash: await readRemoteMurcottdBuildHash(options, remoteDir) }
}

export async function launchMurcottdSlot(
  options: MurcottdSlotOptions,
  identity: MurcottdSlotIdentity
): Promise<ServeReadiness> {
  try {
    return await launchMurcottdSlotAndAwaitReadiness(
      options,
      {
        remoteInstallDir: identity.remoteDir,
        nodePath: options.nodePath,
        fullVersion: identity.version,
        userDataDir: options.userDataDir,
        bindHost: options.bindHost,
        port: options.port,
        // Every SSH launch is client-managed, so every one may idle out and be woken on connect.
        activationRoot: murcottdActivationTransactionRoot(options.host, options.remoteHome)
      },
      expectation(identity)
    )
  } catch (error) {
    throw await withHeldDataRootCode(options, identity, error)
  }
}

/** Proves the slot serves, starting it only on proven exit. */
export async function ensureMurcottdSlotServing(
  options: MurcottdSlotOptions,
  identity: MurcottdSlotIdentity
): Promise<ServeReadiness> {
  const liveness = parseMurcottdLiveness(
    await execMurcottdRemote(
      options,
      murcottdLivenessProbeCommand(options.host, identity.remoteDir)
    )
  )
  if (liveness === 'LIVE') {
    return probeActiveMurcottdReadiness(
      { ...options, remoteInstallDir: identity.remoteDir },
      expectation(identity)
    )
  }
  if (!murcottdLivenessProvenExited(liveness)) {
    throw new MurcottdActiveReadinessError(
      'unverifiable',
      `murcottd ${identity.version} process state is unverifiable.`
    )
  }
  return await launchMurcottdSlot(options, identity)
}

/** murcottd refused the data root to a live owner that still holds it, so retrying cannot succeed. Usually one this app didn't start; an orphan of ours is stopped the same way. */
async function withHeldDataRootCode(
  options: MurcottdSlotOptions,
  identity: MurcottdSlotIdentity,
  error: unknown
): Promise<unknown> {
  if (!(error instanceof MurcottdLaunchReadinessError)) {
    return error
  }
  const owner = heldDataRootOwnerFromMurcottdLog(error.message)
  if (!owner) {
    return error
  }
  try {
    // murcottd.log is append-only, so the refusal may predate this launch; the owner it named must still be live
    // with the same start timestamp so a recycled decimal PID cannot be misattributed.
    const admission = await dataRootOwnerAdmission(options, identity.remoteDir)
    if (admission.decision !== 'defer' || admission.livePid !== owner.pid) {
      return error
    }
    if (owner.startedAt !== null && admission.liveStartedAt !== owner.startedAt) {
      return error
    }
    return new MurcottdLaunchReadinessError(error.verdict, error.message, admission.code)
  } catch {
    return error
  }
}

/** `justLaunched` only for a slot this run started; otherwise the readiness PID must agree. */
export async function stopMurcottdSlot(
  options: MurcottdSlotOptions,
  remoteDir: string,
  justLaunched: boolean,
  expectedPid?: number
): Promise<MurcottdStopOutcome> {
  return parseMurcottdStopOutcome(
    await execMurcottdRemote(
      options,
      stopMurcottdCommand(
        options.host,
        remoteDir,
        justLaunched
          ? {
              waitSeconds: MURCOTTD_SLOT_STOP_WAIT_SECONDS,
              justLaunched: true,
              nodePath: options.nodePath,
              ...(expectedPid !== undefined ? { expectedPid } : {})
            }
          : { waitSeconds: MURCOTTD_SLOT_STOP_WAIT_SECONDS, nodePath: options.nodePath }
      )
    )
  )
}

type MurcottdSlotQuiescence = 'exited' | 'other-slot-serving'

/** Prove candidate exit before replacing state and rule out another running slot, unless it already serves. Missing PID files prove nothing: SSH may drop after nohup but before $! is recorded, so inspect data-root ownership. */
export async function quiesceInterruptedMurcottdSlot(
  options: MurcottdSlotOptions,
  /** `null` when nothing was launched, so only `otherSlot` needs ruling out. */
  version: string | null,
  otherSlot: MurcottdSlotIdentity | null
): Promise<MurcottdSlotQuiescence> {
  const remoteDir = version === null ? null : murcottdSlotDir(options, version)
  const stopped =
    remoteDir === null ? 'already-exited' : await stopMurcottdSlot(options, remoteDir, false)
  let exited = stopped === 'stopped' || stopped === 'already-exited'
  if ((stopped === 'unknown' || stopped === 'unconfirmed') && remoteDir !== null) {
    // No verified answer, e.g. the slot died before readiness; liveness decides.
    exited = murcottdLivenessProvenExited(await slotLiveness(options, remoteDir))
  }
  if (otherSlot) {
    const other = await slotLiveness(options, otherSlot.remoteDir)
    if (other === 'LIVE' && (exited || stopped === 'no-pid')) {
      // The serving slot holds the instance lock, so a PID-less launch cannot own the state.
      await probeActiveMurcottdReadiness(
        { ...options, remoteInstallDir: otherSlot.remoteDir },
        expectation(otherSlot)
      )
      return 'other-slot-serving'
    }
    if (!murcottdLivenessProvenExited(other)) {
      throw new MurcottdActiveReadinessError(
        'unverifiable',
        `murcottd ${version ?? 'candidate'} (${stopped}) and ${otherSlot.version} (${other}) cannot both be ` +
          'ruled out as owners of the shared state; it was not replaced.'
      )
    }
  }
  if (!exited && stopped === 'no-pid' && remoteDir !== null) {
    exited = (await dataRootOwnerAdmission(options, remoteDir)).decision === 'proceed'
  }
  if (!exited) {
    throw new MurcottdActiveReadinessError(
      'unverifiable',
      `murcottd ${version ?? 'candidate'} could not be confirmed stopped (${stopped}); replacing its state would be unsafe.`
    )
  }
  return 'exited'
}

export async function dataRootOwnerAdmission(
  options: MurcottdSlotOptions,
  remoteDir: string
): Promise<MurcottdInitialActivationAdmission> {
  return parseInitialMurcottdActivationAdmission(
    await execMurcottdRemote(
      options,
      initialMurcottdActivationAdmissionCommand(
        options.host,
        options.userDataDir,
        remoteDir,
        options.nodePath
      )
    )
  )
}

/** A dead `.murcottd-pid` can name an older launcher's shell; the data-root owner records must be clear too. */
export async function slotProvenStopped(
  options: MurcottdSlotOptions,
  remoteDir: string,
  /** Slots whose runtime may read the owner records when this slot's own runtime is what broke. */
  fallbackRuntimeDirs: readonly string[] = []
): Promise<boolean> {
  if (!murcottdLivenessProvenExited(await slotLiveness(options, remoteDir))) {
    return false
  }
  for (const dir of [remoteDir, ...fallbackRuntimeDirs]) {
    const output = await execMurcottdRemote(
      options,
      initialMurcottdActivationAdmissionCommand(
        options.host,
        options.userDataDir,
        dir,
        options.nodePath
      )
    ).catch((error: unknown) => {
      // A runtime that exits non-zero answered nothing; a dropped SSH command proves nothing either way.
      if (isUnconfirmedSshCommandTermination(error)) {
        throw error
      }
      return ''
    })
    // Any runtime reads the same owner records; only a silent one (it could not start) tries the next.
    if (/^(CLEAR|LIVE |UNVERIFIABLE )/mu.test(output)) {
      return parseInitialMurcottdActivationAdmission(output).decision === 'proceed'
    }
  }
  return false
}

export async function slotLiveness(
  options: MurcottdSlotOptions,
  remoteDir: string
): Promise<MurcottdLiveness> {
  return parseMurcottdLiveness(
    await execMurcottdRemote(options, murcottdLivenessProbeCommand(options.host, remoteDir))
  )
}
