import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { readNodeFileSyncWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import {
  MURCOTTD_MANAGED_STOP_REQUEST_MAX_BYTES,
  MURCOTTD_MANAGED_STOP_REQUEST_PREFIX,
  MurcottdManagedStopRequestSchema,
  type MurcottdManagedStopContext,
  type MurcottdManagedStopInstance,
  type MurcottdManagedStopRequest
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import {
  readMurcottdInstanceLockRecord,
  type MurcottdLockRecord
} from '../../instance-lock/murcottd-instance-lock-record'

/** Nonce-scoped paths prevent requests from addressing a previous instance. */
export function murcottdManagedStopRequestPath(instance: MurcottdManagedStopInstance): string {
  const digest = createHash('sha256').update(instance.nonce).digest('hex')
  return join(dirname(instance.lockPath), `${MURCOTTD_MANAGED_STOP_REQUEST_PREFIX}.${digest}`)
}

export function readMurcottdManagedStopRequest(path: string): MurcottdManagedStopRequest {
  if (!lstatSync(path).isFile()) {
    throw new Error('murcottd_managed_stop_request_not_regular_file')
  }
  const { buffer } = readNodeFileSyncWithinLimit(path, MURCOTTD_MANAGED_STOP_REQUEST_MAX_BYTES)
  return MurcottdManagedStopRequestSchema.parse(JSON.parse(buffer.toString('utf8')))
}

function sameMurcottdManagedStopInstance(
  left: MurcottdManagedStopInstance,
  right: Pick<MurcottdManagedStopInstance, 'pid' | 'startedAtMs' | 'nonce'>
): boolean {
  return (
    left.pid === right.pid && left.startedAtMs === right.startedAtMs && left.nonce === right.nonce
  )
}

export function murcottdInstanceLockNames(instance: MurcottdManagedStopInstance): boolean {
  return readMurcottdInstanceLockNaming(instance) !== null
}

export function readMurcottdInstanceLockNaming(
  instance: MurcottdManagedStopInstance
): MurcottdLockRecord | null {
  if (!lstatSync(instance.lockPath).isFile()) {
    return null
  }
  const record = readMurcottdInstanceLockRecord(instance.lockPath)
  return record !== null && sameMurcottdManagedStopInstance(instance, record) ? record : null
}

export function validateMurcottdManagedStopRequest(
  context: MurcottdManagedStopContext,
  requestPath: string
): MurcottdManagedStopRequest {
  const request = readMurcottdManagedStopRequest(requestPath)
  if (
    request.version !== context.version ||
    request.runtimeId !== context.runtimeId ||
    // Windows clients and servers may use different separators for the same lock.
    resolve(request.instance.lockPath) !== resolve(context.instance.lockPath) ||
    !sameMurcottdManagedStopInstance(request.instance, context.instance)
  ) {
    throw new Error('murcottd_managed_stop_request_identity_mismatch')
  }
  if (!murcottdInstanceLockNames(context.instance)) {
    throw new Error('murcottd_managed_stop_instance_lock_changed')
  }
  return request
}
