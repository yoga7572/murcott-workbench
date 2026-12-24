import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { readNodeFileHandleWithinLimit } from '../../../shared/file-content/node-bounded-file-reader'
import { MAX_MURCOTTD_LOCK_BYTES } from './murcottd-instance-lock-reclaim'
import {
  parseMurcottdInstanceLockRecord,
  type MurcottdLockRecord
} from './murcottd-instance-lock-record'

const refreshing = new WeakSet<MurcottdLockRecord>()

export function refreshMurcottdLockTimestamp(
  path: string,
  owner: MurcottdLockRecord,
  isHeld: () => boolean = () => true
): void {
  if (!isHeld() || refreshing.has(owner)) {
    return
  }
  refreshing.add(owner)
  void touchOwnedLock(path, owner, isHeld)
    .catch((error: unknown) => {
      if (isHeld()) {
        // A stalled heartbeat lets a machine sharing this machine-id take the lock.
        console.warn('[murcottd] could not refresh the instance lock heartbeat:', error)
      }
    })
    .finally(() => refreshing.delete(owner))
}

async function touchOwnedLock(
  path: string,
  owner: MurcottdLockRecord,
  isHeld: () => boolean
): Promise<void> {
  // Windows requires write access to set timestamps through a handle.
  const flags =
    process.platform === 'win32' ? constants.O_RDWR : constants.O_RDONLY | constants.O_NONBLOCK
  const file = await open(path, flags)
  try {
    if (!isHeld()) {
      return
    }
    // Release or takeover can replace the path while open or utimes is pending.
    const { buffer } = await readNodeFileHandleWithinLimit(file, MAX_MURCOTTD_LOCK_BYTES, {
      regularFileOnly: true
    })
    if (
      isHeld() &&
      parseMurcottdInstanceLockRecord(buffer.toString('utf8'))?.nonce === owner.nonce
    ) {
      const now = new Date()
      await file.utimes(now, now)
    }
  } finally {
    await file.close()
  }
}
