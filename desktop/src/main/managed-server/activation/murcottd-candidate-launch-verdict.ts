import {
  evaluateMurcottdActivation,
  type MurcottdActivationVerdict
} from './murcottd-activation-gate'
import { murcottdActivationTransactionRoot } from './murcottd-activation-transaction'
import type { MurcottdReadinessParse } from '../install/murcottd-remote-launch'
import {
  launchMurcottdAndAwaitReadiness,
  type MurcottdLaunchOwnership,
  type MurcottdRemoteExecTarget
} from '../install/murcottd-remote-runtime-control'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'

type CandidateLaunchTarget = Parameters<typeof launchMurcottdAndAwaitReadiness>[0] &
  MurcottdRemoteExecTarget & {
    remoteHome: string
    nodePath: string
    userDataDir: string
    bindHost: string
    port: number
  }

/** Rethrow unconfirmed SSH cleanup: it provides no candidate evidence and must never mean rejection. */
export async function launchAndJudgeMurcottdSlot(
  options: CandidateLaunchTarget,
  slot: { remoteInstallDir: string; fullVersion: string; buildHash: string }
): Promise<{
  verdict: MurcottdActivationVerdict
  launchError: unknown
  launchOwnership: MurcottdLaunchOwnership
  launchSpawnedPid: number | null
}> {
  let parsed: MurcottdReadinessParse | null = null
  let launchError: unknown
  let launchOwnership: MurcottdLaunchOwnership = 'blocked'
  let launchSpawnedPid: number | null = null
  try {
    const result = await launchMurcottdAndAwaitReadiness(
      {
        ...options,
        onLaunchOwnership: (ownership, spawnedPid) => {
          launchOwnership = ownership
          launchSpawnedPid = spawnedPid ?? null
        }
      },
      {
        remoteInstallDir: slot.remoteInstallDir,
        nodePath: options.nodePath,
        fullVersion: slot.fullVersion,
        userDataDir: options.userDataDir,
        bindHost: options.bindHost,
        port: options.port,
        activationRoot: murcottdActivationTransactionRoot(options.host, options.remoteHome)
      }
    )
    parsed = result
    if (result.reusedIncumbent === true) {
      launchOwnership = 'reused'
      launchSpawnedPid = null
    }
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    launchError = error
  }
  const verdict = evaluateMurcottdActivation(parsed?.state === 'ready' ? parsed.readiness : null, {
    buildHash: slot.buildHash,
    fullVersion: slot.fullVersion
  })
  return { verdict, launchError, launchOwnership, launchSpawnedPid }
}
