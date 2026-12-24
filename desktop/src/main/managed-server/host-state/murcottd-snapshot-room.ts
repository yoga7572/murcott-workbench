/** Check snapshot room before stopping a serving incumbent (#30491). */
import { murcottdRemoteBaseDir } from '../install/murcottd-remote-windows-node'
import { execMurcottdRemoteOr } from '../install/murcottd-remote-runtime-control'
import {
  MURCOTTD_STATE_SNAPSHOT_DIR,
  type MurcottdActivationRecord
} from '../activation/murcottd-activation-record'
import {
  murcottdSnapshotShortfallKb,
  murcottdSnapshotShortfallMessage,
  murcottdSnapshotSpaceCommand,
  parseMurcottdSnapshotSpace
} from './murcottd-state-snapshot-space'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import type { MurcottdSlotOptions } from '../activation/murcottd-recovery-slot'

export const MURCOTTD_SNAPSHOT_SPACE_INSUFFICIENT_CODE = 'murcottd_snapshot_space_insufficient'

export function murcottdSnapshotsRoot(
  options: Pick<MurcottdSlotOptions, 'host' | 'remoteHome'>
): string {
  return joinRemotePath(
    options.host,
    murcottdRemoteBaseDir(options.host, options.remoteHome),
    MURCOTTD_STATE_SNAPSHOT_DIR
  )
}

/** Unknown room proceeds to authoritative capture; return a refusal only for proven insufficient space. */
export async function murcottdSnapshotRoomRefusal(
  options: MurcottdSlotOptions,
  record: MurcottdActivationRecord,
  fullVersion: string
): Promise<string | null> {
  const baseDir = murcottdRemoteBaseDir(options.host, options.remoteHome)
  const command = murcottdSnapshotSpaceCommand(
    options.host,
    options.userDataDir,
    murcottdSnapshotsRoot(options),
    baseDir,
    record.snapshot ? [record.snapshot.dirName] : []
  )
  if (!command) {
    return null
  }
  const space = parseMurcottdSnapshotSpace(await measureRoom(options, command))
  const shortfall = murcottdSnapshotShortfallKb(space)
  return space && shortfall !== null
    ? murcottdSnapshotShortfallMessage(space, shortfall, {
        userDataDir: options.userDataDir,
        baseDir,
        fullVersion,
        active: record.active
      })
    : null
}

async function measureRoom(options: MurcottdSlotOptions, command: string): Promise<string> {
  try {
    return await execMurcottdRemoteOr(options, command)
  } catch (error) {
    // Unconfirmed read-only cleanup leaves room unknown; capture decides, unless caller cancelled.
    if (isUnconfirmedSshCommandTermination(error) && !options.signal?.aborted) {
      return ''
    }
    throw error
  }
}
