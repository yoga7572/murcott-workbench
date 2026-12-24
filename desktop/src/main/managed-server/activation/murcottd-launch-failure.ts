import { MurcottdWindowsLaunchFailedError } from '../install/murcottd-remote-launch-windows'
import { MurcottdLaunchReadinessError } from './murcottd-active-readiness'

/** A launch that ended a run: it never became ready, or the host reported it could not start. */
export function isMurcottdLaunchFailure(error: unknown): error is Error {
  return (
    error instanceof MurcottdLaunchReadinessError ||
    error instanceof MurcottdWindowsLaunchFailedError
  )
}

/** Only a readiness failure had a running murcottd, whose death the next murcottd will report. */
export function murcottdLaunchFailureRanProcess(error: Error): boolean {
  return error instanceof MurcottdLaunchReadinessError
}
