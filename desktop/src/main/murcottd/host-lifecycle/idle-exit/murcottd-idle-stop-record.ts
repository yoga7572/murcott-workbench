// Consume clean idle-stop evidence once; discard failed stops so later crashes cannot inherit it.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { readNodeFileSyncWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import {
  MURCOTTD_IDLE_STOP_RECORD_FILENAME,
  MurcottdIdleStopRecordSchema,
  type MurcottdIdleStopRecord
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-idle-exit'
import type { MurcottdIdleExitEvidence } from './murcottd-idle-exit-monitor'
import { hasErrorCode } from '../../../daemon/endpoint/identity/daemon-process-inspection'

const RECORD_MAX_BYTES = 16 * 1024

export function murcottdIdleStopRecordPath(userDataPath: string): string {
  return join(userDataPath, MURCOTTD_IDLE_STOP_RECORD_FILENAME)
}

export function writeMurcottdIdleStopRecord(
  userDataPath: string,
  evidence: MurcottdIdleExitEvidence,
  version: string
): void {
  const record: MurcottdIdleStopRecord = {
    schemaVersion: 1,
    kind: 'murcottd_idle_stop',
    pid: process.pid,
    version,
    quietSince: new Date(evidence.quietSince).toISOString(),
    stoppedAt: new Date(evidence.stoppedAt).toISOString(),
    idleTimeoutMs: evidence.timeoutMs
  }
  if (!writeDurableSecureJsonFile(murcottdIdleStopRecordPath(userDataPath), record)) {
    throw new Error('murcottd_idle_stop_record_permissions_unconfirmed')
  }
}

export function consumeMurcottdIdleStopRecord(userDataPath: string): MurcottdIdleStopRecord | null {
  const path = murcottdIdleStopRecordPath(userDataPath)
  let record: MurcottdIdleStopRecord | null = null
  try {
    const raw = readNodeFileSyncWithinLimit(path, RECORD_MAX_BYTES).buffer.toString('utf8')
    record = MurcottdIdleStopRecordSchema.parse(JSON.parse(raw))
  } catch (error) {
    if (hasErrorCode(error, 'ENOENT')) {
      return null
    }
    console.error('[murcottd] ignoring an unreadable idle-stop record:', error)
  }
  rmSync(path, { force: true })
  return record
}

export function discardMurcottdIdleStopRecord(userDataPath: string): void {
  rmSync(murcottdIdleStopRecordPath(userDataPath), { force: true })
}
