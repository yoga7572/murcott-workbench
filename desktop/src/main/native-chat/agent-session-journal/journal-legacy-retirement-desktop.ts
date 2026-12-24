import type { MurcottdInstanceLock } from '../../murcottd/instance-lock/murcottd-instance-lock-hold'

// Only Electron preflight can nominate its acquired lock. Other hosts still run the proof.
let desktop: MurcottdInstanceLock | undefined

export async function setJournalRetirementDesktop(
  lock: MurcottdInstanceLock,
  packaged: boolean,
  serveMode: boolean
): Promise<void> {
  desktop = undefined
  if (!packaged || serveMode || lock.record.role !== 'desktop') {
    return
  }
  if (process.platform === 'linux') {
    const { isWslGuestProcessAsync } =
      await import('../../wsl/filesystem/wsl-guest-windows-drive-path')
    if (await isWslGuestProcessAsync()) {
      return
    }
  }
  desktop = lock
}

export function journalRetirementDesktop(): MurcottdInstanceLock | undefined {
  return desktop
}
