// Tests run the real Windows-drive checks as a WSL-host murcottd sees them: the host marker, Linux,
// and a mountinfo naming `mountPoint` as drive C:. Pair with a node:fs/promises mock that answers
// /proc/self/mountinfo from `wslHostDriveMountInfo`.
import { MURCOTTD_WSL_HOST_ENV } from '../../../../shared/remote-runtime/serve-supervisor/murcottd-server-launch-env'

export const wslHostDriveMountInfo = { text: '' }

/** One drvfs mount line, as /proc/self/mountinfo spells it. */
export function drvfsMountInfoLine(mountPoint: string): string {
  return `36 25 0:31 / ${mountPoint} rw,noatime - drvfs C: rw,uid=1000\n`
}

/** Makes this process read as a WSL-host murcottd with `mountPoint` on drive C:; returns the undo. */
export function simulateWslHostDrive(mountPoint: string): () => void {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const previous = {
    host: process.env[MURCOTTD_WSL_HOST_ENV],
    distro: process.env.WSL_DISTRO_NAME
  }
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  process.env[MURCOTTD_WSL_HOST_ENV] = '1'
  process.env.WSL_DISTRO_NAME = 'Ubuntu'
  wslHostDriveMountInfo.text = drvfsMountInfoLine(mountPoint)
  return () => {
    if (platform) {
      Object.defineProperty(process, 'platform', platform)
    }
    restoreEnv(MURCOTTD_WSL_HOST_ENV, previous.host)
    restoreEnv('WSL_DISTRO_NAME', previous.distro)
    wslHostDriveMountInfo.text = ''
  }
}

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}
