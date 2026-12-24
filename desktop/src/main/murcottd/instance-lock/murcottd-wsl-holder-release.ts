/**
 * Lets a WSL distro stop once its murcottd idle-stops with nothing left to keep (R40). The desktop's
 * holder keeps the distro up; it reads this request and ends after murcottd's pid exits.
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { MURCOTTD_WSL_HOLDER_RELEASE_FILENAME } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-idle-exit'
import { writeSecureFile } from '../../../shared/secure-storage/secure-file'
import { MURCOTTD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/murcottd-server-launch-env'
import type { MurcottdDaemonRetirement } from '../daemon/murcottd-daemon-retirement'

export function murcottdWslHolderReleasePath(userDataPath: string): string {
  return join(userDataPath, MURCOTTD_WSL_HOLDER_RELEASE_FILENAME)
}

/**
 * Only a WSL-host launch has a holder, and only a daemon that proved itself empty and left shows
 * no terminal would die with the distro. Why the launch marker: a setsid'd murcottd may lack WSL_DISTRO_NAME.
 */
export function idleStopMayReleaseWslHolder(
  env: NodeJS.ProcessEnv,
  daemon: MurcottdDaemonRetirement
): boolean {
  return env[MURCOTTD_WSL_HOST_ENV] === '1' && daemon.retirement === 'retired'
}

export function requestMurcottdWslHolderRelease(userDataPath: string, pid = process.pid): void {
  writeSecureFile(murcottdWslHolderReleasePath(userDataPath), `${pid}\n`)
}

/**
 * A starting murcottd may be given work, so any earlier request no longer stands. WSL-host launches
 * only; never throws, so a locked or unwritable data root cannot fail a start or a stop.
 */
export function withdrawMurcottdWslHolderRelease(
  userDataPath: string,
  env: NodeJS.ProcessEnv = process.env
): void {
  if (env[MURCOTTD_WSL_HOST_ENV] !== '1') {
    return
  }
  try {
    rmSync(murcottdWslHolderReleasePath(userDataPath), { force: true })
  } catch (error) {
    console.error('[murcottd] could not withdraw the WSL holder release request:', error)
  }
}
