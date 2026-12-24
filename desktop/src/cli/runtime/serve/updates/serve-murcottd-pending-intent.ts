/** The server asks for a cutover by leaving an intent and exiting cleanly; anything else that ends it is a failed install the next server must report. */
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '../../../../shared/app-lifecycle/launch/single-instance-exit-code'
import {
  murcottdPendingActivationPath,
  murcottdUpdateNoticePath,
  parseMurcottdPendingActivationIntent,
  type MurcottdPendingActivationIntent,
  type MurcottdUpdateFailureNotice
} from '../../../../shared/remote-runtime/serve-supervisor/murcottd-supervised-update-handoff'

export type ServeChildExit = {
  pid: number | null
  code: number | null
  signal: NodeJS.Signals | null
}

function isProcessGone(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return false
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'ESRCH'
  }
}

export async function writeMurcottdUpdateFailureNotice(
  userDataPath: string,
  targetVersion: string,
  message: string
): Promise<void> {
  const path = murcottdUpdateNoticePath(userDataPath)
  const tempPath = `${path}.${process.pid}.tmp`
  const notice: MurcottdUpdateFailureNotice = {
    schemaVersion: 1,
    failurePhase: 'install',
    targetVersion,
    message,
    failedAt: new Date().toISOString()
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await writeFile(tempPath, `${JSON.stringify(notice, null, 2)}\n`, { mode: 0o600 })
  await rename(tempPath, path)
}

export function clearMurcottdUpdateFailureNotice(userDataPath: string): Promise<void> {
  return rm(murcottdUpdateNoticePath(userDataPath), { force: true })
}

export function consumePendingMurcottdActivationIntent(userDataPath: string): Promise<void> {
  return rm(murcottdPendingActivationPath(userDataPath), { force: true })
}

/** The notice lands before the intent goes, so a crash between the two reports the failure again rather than never. */
export async function refusePendingMurcottdActivationIntent(
  userDataPath: string,
  intent: MurcottdPendingActivationIntent,
  why: string
): Promise<void> {
  await writeMurcottdUpdateFailureNotice(
    userDataPath,
    intent.candidateAppVersion,
    `Update to ${intent.candidateAppVersion} was not installed: ${why}`
  )
  await consumePendingMurcottdActivationIntent(userDataPath)
}

/** Honors an intent only for the exact server that wrote it and then exited cleanly by itself. */
export async function claimPendingMurcottdActivationIntent(options: {
  userDataPath: string
  exit: ServeChildExit
  isStopped: () => boolean
}): Promise<
  | { kind: 'intent'; intent: MurcottdPendingActivationIntent }
  | { kind: 'none' }
  | { kind: 'interrupted' }
> {
  const { userDataPath, exit } = options
  // A standby child that lost the profile lock never owns the serving server's intent.
  if (exit.code === SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE) {
    return { kind: 'none' }
  }
  const raw = await readFile(murcottdPendingActivationPath(userDataPath), 'utf8').catch(() => null)
  if (raw === null) {
    return { kind: 'none' }
  }
  const intent = parseMurcottdPendingActivationIntent(raw)
  if (!intent) {
    // Unreadable, so there is no target version to report against.
    await consumePendingMurcottdActivationIntent(userDataPath)
    return { kind: 'none' }
  }
  if (exit.pid !== intent.incumbentPid) {
    // Another server's request: stale once that server is gone, untouched while it may still act on it.
    if (isProcessGone(intent.incumbentPid)) {
      await refusePendingMurcottdActivationIntent(
        userDataPath,
        intent,
        'the server that requested it stopped first.'
      )
    }
    return { kind: 'none' }
  }
  if (exit.signal || exit.code !== 0) {
    const how = exit.signal
      ? `was ended by ${exit.signal}`
      : `exited with code ${String(exit.code)}`
    await refusePendingMurcottdActivationIntent(
      userDataPath,
      intent,
      `the server ${how} before the cutover.`
    )
    return { kind: 'none' }
  }
  if (options.isStopped()) {
    await refusePendingMurcottdActivationIntent(
      userDataPath,
      intent,
      'the server was stopped before the cutover.'
    )
    return { kind: 'interrupted' }
  }
  return { kind: 'intent', intent }
}
