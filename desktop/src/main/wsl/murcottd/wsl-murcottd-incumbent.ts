/** E1: open a temporary bridge for incumbent census before activation. Unproven state is unverifiable, never zero; WSL has no standing deploy tunnel. */
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { MURCOTTD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import {
  type MurcottdTerminalCensus,
  UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { ServeReadiness } from '../../server/serve-readiness'
import { probeActiveMurcottdReadiness } from '../../managed-server/activation/murcottd-active-readiness'
import { murcottdBoundPort } from '../../managed-server/lifecycle/murcottd-managed-bound-port'
import { managedMurcottdInstallDir } from '../../managed-server/lifecycle/murcottd-managed-runtime-context'
import { wakeStoppedManagedMurcottd } from '../../managed-server/lifecycle/murcottd-managed-wake'
import type { MurcottdRemoteContext } from '../../managed-server/install/murcottd-remote-context'
import {
  slotProvenStopped,
  type MurcottdSlotOptions
} from '../../managed-server/activation/murcottd-recovery-slot'
import { errorMessage } from '../../../shared/errors/error-message'
import { readRemoteMurcottdBuildHash } from '../../managed-server/install/murcottd-remote-build-hash'
import {
  requestMurcottdTerminalCensus,
  type MurcottdTerminalCensusRequestOptions
} from '../../managed-server/lifecycle/murcottd-terminal-census-client'
import { updateTerminalCounts } from '../../managed-server/activation/murcottd-fenced-stop'
import { tunneledMurcottdPairingCode } from '../../managed-server/lifecycle/murcottd-tunneled-pairing'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import type { WslMurcottdHostTarget } from './wsl-murcottd-host-target'
import { listenWslMurcottdStdioBridge } from './wsl-murcottd-stdio-bridge'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import {
  murcottdLaunchBlockedCause,
  type MurcottdLaunchBlockedError
} from '../../managed-server/activation/murcottd-launch-blocked'

export type WslMurcottdIncumbent = {
  census: MurcottdTerminalCensus
  /** The incumbent's proven readiness; null when it could not be started or proven. */
  readiness: ServeReadiness | null
  /** Recount without wake and close terminal admission before activation stops the incumbent; unreadable never means zero. */
  recount: (admissionFenceId?: string) => Promise<MurcottdTerminalCensus>
  /** Reopens the admission `recount` closed, when the incumbent keeps running. */
  releaseAdmission: (admissionFenceId?: string) => Promise<void>
  /** The slot guard refused to start the incumbent; an update deferred over it carries this. */
  launchBlocked?: MurcottdLaunchBlockedError
}

type IncumbentArgs = {
  context: MurcottdRemoteContext<WslMurcottdHostTarget>
  slot: MurcottdSlotOptions
  /** This desktop's enrolled pairing; null before its first pairing. */
  paired?: PairingOffer | null
  /** The staged candidate, whose runtime can read owner records if the incumbent's broke (#52171). */
  candidateVersion?: string
}

const UNREADABLE: WslMurcottdIncumbent = {
  census: UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
  readiness: null,
  recount: async () => UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
  releaseAdmission: async () => {}
}

/** An incumbent never woken has no daemon to ask; say which check stopped it, not that the daemon was silent. */
function unreadableBecause(
  because: string,
  launchBlocked?: MurcottdLaunchBlockedError
): WslMurcottdIncumbent {
  const census = {
    ...UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
    unansweredBecause: because
  }
  return {
    ...UNREADABLE,
    census,
    recount: async () => census,
    ...(launchBlocked ? { launchBlocked } : {})
  }
}

function wakeBlockedReason(
  wake: Awaited<ReturnType<typeof wakeStoppedManagedMurcottd>>,
  version: string
): string | null {
  if (wake.outcome === 'unverifiable') {
    return (
      `Murcott could not tell whether murcottd ${version} is still running on the host: its PID ` +
      'check was inconclusive, or another process still runs that build.'
    )
  }
  if (wake.outcome === 'fenced') {
    return 'Another launch or update holds the activation lock on the host.'
  }
  return wake.outcome === 'recovery-refused' ? wake.reason : null
}

export type WslMurcottdIncumbentDependencies = {
  wake: typeof wakeStoppedManagedMurcottd
  probe: typeof probeActiveMurcottdReadiness
  readBuildHash: typeof readRemoteMurcottdBuildHash
  listen: (
    transport: MurcottdHostTransport,
    remotePort: number,
    target: WslMurcottdHostTarget
  ) => Promise<StartedPortForward>
  census: typeof requestMurcottdTerminalCensus
  provenStopped: typeof slotProvenStopped
}

const DEFAULT_DEPENDENCIES: WslMurcottdIncumbentDependencies = {
  wake: wakeStoppedManagedMurcottd,
  probe: probeActiveMurcottdReadiness,
  readBuildHash: readRemoteMurcottdBuildHash,
  listen: (transport, remotePort, target) =>
    listenWslMurcottdStdioBridge(transport, {
      environmentId: target.id,
      distro: target.distro,
      remotePort,
      localPort: 0,
      label: `Murcott server in WSL: ${target.label} (update check)`
    }),
  census: requestMurcottdTerminalCensus,
  provenStopped: slotProvenStopped
}

/** Wake reboot/idle-stopped incumbent, census its daemon, then close the temporary bridge before returning. */
export async function readWslMurcottdIncumbent(
  args: IncumbentArgs,
  dependencies: WslMurcottdIncumbentDependencies = DEFAULT_DEPENDENCIES
): Promise<WslMurcottdIncumbent> {
  const record = args.context.activationRecord
  const activatedAt = record.activatedAt ? Date.parse(record.activatedAt) : Number.NaN
  if (!record.active || !Number.isFinite(activatedAt) || activatedAt < 0) {
    return UNREADABLE
  }
  let readiness: ServeReadiness
  try {
    const wake = await dependencies.wake(args.slot)
    if (wake.outcome === 'started') {
      readiness = wake.readiness
    } else if (wake.outcome === 'serving') {
      const remoteInstallDir = managedMurcottdInstallDir(args.context, record.active)
      readiness = await dependencies.probe(
        { ...args.slot, remoteInstallDir },
        {
          buildHash: await dependencies.readBuildHash(args.slot, remoteInstallDir),
          fullVersion: record.active
        }
      )
    } else {
      const because = wakeBlockedReason(wake, record.active)
      const launchBlocked = wake.outcome === 'recovery-refused' ? wake.launchBlocked : undefined
      return because ? unreadableBecause(because, launchBlocked) : UNREADABLE
    }
  } catch (error) {
    return await stoppedIncumbent(args, record.active, error, dependencies)
  }
  const counts = updateTerminalCounts((options) =>
    countIncumbentTerminals(args, readiness, activatedAt, dependencies, options)
  )
  return {
    census: await counts.countFirst(),
    readiness,
    recount: counts.recountCensus,
    releaseAdmission: counts.releaseIncumbentAdmission
  }
}

/** A failed wake may leave the incumbent proven dead (#52171); then only daemons, which the candidate probes, can hold terminals. */
async function stoppedIncumbent(
  args: IncumbentArgs,
  version: string,
  error: unknown,
  dependencies: WslMurcottdIncumbentDependencies
): Promise<WslMurcottdIncumbent> {
  const remoteDir = managedMurcottdInstallDir(args.context, version)
  // A live data-root owner (e.g. murcottd_instance_lock_held) means the incumbent survived its PID record.
  const fallback = args.candidateVersion
    ? [managedMurcottdInstallDir(args.context, args.candidateVersion)]
    : []
  const provenStopped = (): Promise<boolean> =>
    dependencies.provenStopped(args.slot, remoteDir, fallback)
  // A guard refusal already says the server did not start, and why, in full. Kept even when the
  // slot can't be proven stopped (another uid's server on the data root), so the deferral holds.
  const launchBlocked = murcottdLaunchBlockedCause(error)
  const unproven = launchBlocked
    ? unreadableBecause(launchBlocked.message, launchBlocked)
    : UNREADABLE
  try {
    if (!(await provenStopped())) {
      return unproven
    }
  } catch {
    return unproven
  }
  const census: MurcottdTerminalCensus = {
    ...UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
    inProcessSessions: 0,
    incumbentStopped: true,
    unansweredBecause: launchBlocked
      ? launchBlocked.message
      : `murcottd ${version} is not running and could not be started: ${launchFailureSummary(error)}`
  }
  return {
    census,
    ...(launchBlocked ? { launchBlocked } : {}),
    readiness: null,
    // The activation recounts under its fence; another client may have started the slot since.
    recount: async () =>
      (await provenStopped().catch(() => false)) ? census : UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
    releaseAdmission: async () => {}
  }
}

const LAUNCH_FAILURE_SUMMARY_MAX_CHARS = 240

/** The deferral reason reaches the UI; keep the first line, never the appended murcottd.log tail. */
export function launchFailureSummary(error: unknown): string {
  const first = errorMessage(error).split(/\r?\n/u)[0]?.trim() ?? ''
  return first.length > LAUNCH_FAILURE_SUMMARY_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(first, LAUNCH_FAILURE_SUMMARY_MAX_CHARS - 1)}…`
    : first
}

async function countIncumbentTerminals(
  args: IncumbentArgs,
  readiness: ServeReadiness,
  activatedAt: number,
  dependencies: WslMurcottdIncumbentDependencies,
  options: MurcottdTerminalCensusRequestOptions
): Promise<MurcottdTerminalCensus> {
  let forward: StartedPortForward | null = null
  try {
    forward = await dependencies.listen(
      args.slot.conn,
      murcottdBoundPort(readiness) ?? MURCOTTD_MANAGED_REMOTE_PORT,
      args.context.target
    )
    // Use enrolled grants; startup offers would enroll a fresh device on every census.
    const offer = parsePairingCode(
      tunneledMurcottdPairingCode(readiness, forward.entry.localPort, args.paired)
    )
    if (!offer) {
      return UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
    }
    return await dependencies.census(
      pairedRuntimeConnectionFromOffer(offer),
      activatedAt,
      undefined,
      options
    )
  } catch {
    return UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
  } finally {
    await forward?.close().catch(() => {})
  }
}
