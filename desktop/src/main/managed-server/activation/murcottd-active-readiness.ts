import { endMurcottdLaunchBlockStreaksOn } from './murcottd-launch-blocked'
import {
  evaluateMurcottdActivation,
  type MurcottdActivationExpectation
} from './murcottd-activation-gate'
import {
  murcottdLivenessProbeCommand,
  parseMurcottdLiveness,
  type MurcottdLaunchSpec,
  type MurcottdReadinessParse
} from '../install/murcottd-remote-launch'
import {
  execMurcottdRemote,
  launchMurcottdAndAwaitReadiness,
  type MurcottdRemoteExecTarget
} from '../install/murcottd-remote-runtime-control'
import {
  parseMurcottdReadinessWaitOutput,
  readMurcottdReadinessNowCommand
} from '../install/murcottd-remote-readiness-wait'
import type { ServeReadiness } from '../../server/serve-readiness'
import { withMurcottdLogTail } from '../install/murcottd-remote-log-tail'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

type MurcottdReadinessFailureVerdict = 'exited' | 'unverifiable' | 'rejected'

export class MurcottdActiveReadinessError extends Error {
  constructor(
    readonly verdict: MurcottdReadinessFailureVerdict,
    message: string
  ) {
    super(message)
    this.name = 'MurcottdActiveReadinessError'
  }
}

/** A launched murcottd that did not publish acceptable readiness; inspection failures stay the base error. */
export class MurcottdLaunchReadinessError extends MurcottdActiveReadinessError {
  constructor(
    verdict: MurcottdReadinessFailureVerdict,
    message: string,
    /** A setup deferral code, when the host proved why the launch failed. */
    readonly code?: string
  ) {
    super(verdict, message)
    this.name = 'MurcottdLaunchReadinessError'
  }
}

function gatedReadiness(
  parsed: MurcottdReadinessParse,
  expectation: MurcottdActivationExpectation,
  label: string
): ServeReadiness {
  const readiness = parsed.state === 'ready' ? parsed.readiness : null
  const verdict = evaluateMurcottdActivation(readiness, expectation)
  if (verdict.decision === 'reject') {
    throw new MurcottdActiveReadinessError(
      'rejected',
      `${label} failed its readiness check: ${verdict.reason}`
    )
  }
  if (!readiness) {
    throw new MurcottdActiveReadinessError(
      'rejected',
      `${label} passed activation without a readiness payload.`
    )
  }
  const coverage = murcottdDaemonCoverageRefusal(readiness)
  if (coverage) {
    throw new MurcottdActiveReadinessError('rejected', `${label} ${coverage}`)
  }
  return readiness
}

/** Require PTY self-test coverage, or handshake on platforms that cannot spawn-probe. Older slots without coverage metadata retain the identity-only gate. */
function murcottdDaemonCoverageRefusal(readiness: ServeReadiness): string | null {
  const health = readiness.health
  const coverage = health?.terminalDaemon?.selfTest?.coverage
  if (!health || coverage === undefined || coverage === 'pty-spawn') {
    return null
  }
  if (coverage === 'handshake' && health.platform === 'win32') {
    return null
  }
  return (
    `reported terminal-daemon coverage '${String(coverage)}', which does not prove a PTY can ` +
    `be created on ${health.platform}.`
  )
}

export async function probeActiveMurcottdReadiness(
  target: MurcottdRemoteExecTarget & { remoteInstallDir: string },
  expectation: MurcottdActivationExpectation
): Promise<ServeReadiness> {
  assertActiveMurcottdLive(
    await execMurcottdRemote(
      target,
      murcottdLivenessProbeCommand(target.host, target.remoteInstallDir)
    ),
    expectation
  )
  const readiness = activeMurcottdReadinessFromOutput(
    target.host,
    await execMurcottdRemote(
      target,
      readMurcottdReadinessNowCommand(target.host, target.remoteInstallDir)
    ),
    expectation
  )
  // The active slot is live and ready: an earlier run of launch refusals on this host is over.
  endMurcottdLaunchBlockStreaksOn(target.conn)
  return readiness
}

/** Throws unless the liveness probe's answer proves the active slot's process is running. */
export function assertActiveMurcottdLive(
  livenessOutput: string,
  expectation: MurcottdActivationExpectation
): void {
  const liveness = parseMurcottdLiveness(livenessOutput)
  if (liveness === 'DEAD') {
    throw new MurcottdActiveReadinessError(
      'exited',
      `murcottd ${expectation.fullVersion} is recorded active but its process has exited.`
    )
  }
  if (liveness === 'NEVER_LAUNCHED') {
    throw new MurcottdActiveReadinessError(
      'exited',
      `murcottd ${expectation.fullVersion} is recorded active but was never started from its install directory.`
    )
  }
  if (liveness !== 'LIVE') {
    throw new MurcottdActiveReadinessError(
      'unverifiable',
      `murcottd ${expectation.fullVersion} process state is unverifiable.`
    )
  }
}

export function activeMurcottdReadinessFromOutput(
  host: RemoteHostPlatform,
  readinessOutput: string,
  expectation: MurcottdActivationExpectation
): ServeReadiness {
  return gatedReadiness(
    parseMurcottdReadinessWaitOutput(host, readinessOutput),
    expectation,
    'The active murcottd'
  )
}

/** Accept recovery/rollback launches only when they prove the expected build. */
export async function launchMurcottdSlotAndAwaitReadiness(
  target: MurcottdRemoteExecTarget & {
    readinessTimeoutMs?: number
    sleep?: (ms: number) => Promise<void>
  },
  spec: MurcottdLaunchSpec,
  expectation: MurcottdActivationExpectation
): Promise<ServeReadiness> {
  const parsed = await launchMurcottdAndAwaitReadiness(target, spec)
  try {
    return gatedReadiness(parsed, expectation, `murcottd ${spec.fullVersion}`)
  } catch (error) {
    if (!(error instanceof MurcottdActiveReadinessError)) {
      throw error
    }
    const message = await withMurcottdLogTail(target, spec.remoteInstallDir, error.message)
    throw new MurcottdLaunchReadinessError(error.verdict, message)
  }
}
