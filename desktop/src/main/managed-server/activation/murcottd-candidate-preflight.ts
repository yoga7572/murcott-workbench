import { errorMessage } from '../../../shared/errors/error-message'
import {
  MurcottdPreflightUnansweredError,
  preflightInstalledMurcottd
} from '../install/murcottd-remote-preflight'

type MurcottdCandidatePreflightFailure = {
  // A failed preflight is remembered as host incompatibility; an unanswered one is retried next connect.
  code: 'murcottd_candidate_preflight_failed' | 'murcottd_candidate_preflight_unanswered'
  failure: string
}

/** Preflight before any stop; asked to, the candidate also names the daemon generations under the served data root. */
export async function preflightMurcottdCandidate(
  options: Omit<Parameters<typeof preflightInstalledMurcottd>[0], 'probeDaemonsUnder'> & {
    userDataDir: string
  },
  probeDaemons: boolean
): Promise<
  { hostDaemonProtocols: readonly number[] | undefined } | MurcottdCandidatePreflightFailure
> {
  try {
    const answer = await preflightInstalledMurcottd({
      ...options,
      ...(probeDaemons ? { probeDaemonsUnder: options.userDataDir } : {})
    })
    return { hostDaemonProtocols: answer.liveDaemonProtocols ?? undefined }
  } catch (error) {
    options.signal?.throwIfAborted()
    return {
      code:
        error instanceof MurcottdPreflightUnansweredError
          ? 'murcottd_candidate_preflight_unanswered'
          : 'murcottd_candidate_preflight_failed',
      failure: `Candidate profile preflight failed; the incumbent was not stopped: ${errorMessage(error)}`
    }
  }
}
