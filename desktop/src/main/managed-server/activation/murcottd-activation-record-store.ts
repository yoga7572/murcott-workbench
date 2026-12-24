// Unreadable activation records must fail closed; treating them as absent could overwrite a live install and its rollback target.
import type { MurcottdHostTransport } from '../install/murcottd-host-transport'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'
import {
  MURCOTTD_ACTIVATION_FILENAME,
  emptyMurcottdActivationRecord,
  parseMurcottdActivationRecord,
  parseMurcottdActivationRecordStrict,
  serializeMurcottdActivationRecord,
  type MurcottdActivationReadResult,
  type MurcottdActivationRecord
} from './murcottd-activation-record'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import {
  readBoundedMurcottdRemoteRecord,
  writeAtomicMurcottdRemoteRecord
} from '../install/murcottd-remote-record-file'

const MURCOTTD_ACTIVATION_RECORD_MAX_BYTES = 64 * 1024

type ActivationRecordTarget = {
  conn: MurcottdHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  signal?: AbortSignal
}

export function murcottdActivationPath(host: RemoteHostPlatform, remoteHome: string): string {
  return joinRemotePath(host, remoteHome, RELAY_REMOTE_DIR, MURCOTTD_ACTIVATION_FILENAME)
}

async function readActivationRecordState(
  options: ActivationRecordTarget
): Promise<MurcottdActivationReadResult> {
  const read = await readBoundedMurcottdRemoteRecord(
    options,
    murcottdActivationPath(options.host, options.remoteHome),
    MURCOTTD_ACTIVATION_RECORD_MAX_BYTES
  )
  return read.state === 'absent' ? read : parseMurcottdActivationRecord(read.raw)
}

export async function readMurcottdActivationRecord(
  options: ActivationRecordTarget
): Promise<MurcottdActivationRecord> {
  const parsed = await readActivationRecordState(options)
  if (parsed.state === 'ok') {
    return parsed.record
  }
  if (parsed.state === 'unreadable') {
    throw new Error(`Cannot read this host's murcottd activation record: ${parsed.reason}`)
  }
  return emptyMurcottdActivationRecord()
}

/** For a supervisor boot: only a missing file or an explicit null means nothing is active. */
export async function readMurcottdActivationRecordStrict(
  options: ActivationRecordTarget
): Promise<MurcottdActivationRecord> {
  const path = murcottdActivationPath(options.host, options.remoteHome)
  const read = await readBoundedMurcottdRemoteRecord(
    options,
    path,
    MURCOTTD_ACTIVATION_RECORD_MAX_BYTES
  )
  if (read.state === 'absent') {
    return emptyMurcottdActivationRecord()
  }
  const parsed = parseMurcottdActivationRecordStrict(read.raw)
  if (parsed.state !== 'ok') {
    throw new Error(
      `The activation record at ${path} is malformed (${parsed.state === 'absent' ? 'empty' : parsed.reason}).`
    )
  }
  return parsed.record
}

/** Refuse replacement of unreadable records, including schemas written by newer clients. */
export async function writeMurcottdActivationRecord(
  options: ActivationRecordTarget,
  record: MurcottdActivationRecord
): Promise<void> {
  const existing = await readActivationRecordState(options)
  if (existing.state === 'unreadable') {
    throw new Error(
      `Refusing to overwrite this host's murcottd activation record: ${existing.reason}`
    )
  }
  await writeAtomicMurcottdRemoteRecord(
    options,
    murcottdActivationPath(options.host, options.remoteHome),
    serializeMurcottdActivationRecord(record)
  )
}
