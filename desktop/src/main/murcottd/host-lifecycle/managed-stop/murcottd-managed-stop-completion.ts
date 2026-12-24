// Request shutdown without signaling; only kernel identity, owner change or PID absence proves exit.
import { setTimeout as delay } from 'node:timers/promises'
import { writeDurableSecureJsonFile } from '../../../../shared/secure-storage/secure-file'
import {
  MurcottdManagedStopRequestSchema,
  murcottdManagedStopRequestKey,
  type MurcottdManagedStopInstance,
  type MurcottdManagedStopRequest,
  type MurcottdManagedStopVerdict
} from '../../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import {
  compareMurcottdProcessIdentity,
  recordedMurcottdProcessIncarnation,
  type MurcottdProcessIdentityReaders,
  type MurcottdRecordedIdentity
} from '../../instance-lock/murcottd-process-start-time'
import { getPsProcessIdentityAsync } from '../../../daemon/endpoint/identity/daemon-process-identity-query'
import {
  hasErrorCode,
  inspectProcessSignal
} from '../../../daemon/endpoint/identity/daemon-process-inspection'
import { persistMurcottdCompletedStopReceipt } from './murcottd-completed-stop-receipt'
import { readMurcottdManagedStopDecision } from './murcottd-managed-stop-decision'
import { withdrawMurcottdManagedStopRequest } from './murcottd-managed-stop-cancellation'
import {
  murcottdInstanceLockNames,
  murcottdManagedStopRequestPath,
  readMurcottdInstanceLockNaming,
  readMurcottdManagedStopRequest
} from './murcottd-managed-stop-request'
import {
  MURCOTTD_STOP_COMPLETION_POLL_ATTEMPTS,
  MURCOTTD_STOP_COMPLETION_POLL_MS
} from './murcottd-stop-deadlines'

type MurcottdProcessProbe = (pid: number) => 'alive' | 'missing' | 'unverifiable'

export type MurcottdManagedStopCompletionOptions = MurcottdProcessIdentityReaders & {
  probeProcess?: MurcottdProcessProbe
  sleep?: () => Promise<void>
  attempts?: number
  now?: () => Date
}

function defaultProbe(pid: number): ReturnType<MurcottdProcessProbe> {
  const signal = inspectProcessSignal(pid)
  // EPERM proves some process holds the PID; it cannot prove ours exited.
  return signal === 'occupied' ? 'alive' : signal === 'missing' ? 'missing' : 'unverifiable'
}

async function observeInstance(
  instance: MurcottdManagedStopInstance,
  recorded: MurcottdRecordedIdentity,
  options: MurcottdManagedStopCompletionOptions
): Promise<MurcottdManagedStopVerdict> {
  const probe = (options.probeProcess ?? defaultProbe)(instance.pid)
  if (probe !== 'alive') {
    return probe === 'missing' ? 'exited' : 'unverifiable'
  }
  // macOS reads start time by forking setuid ps: run it async so polls never block this loop.
  // Linux procfs, Windows kernel reads and recorded incarnations stay with the sync readers.
  const startedAtMs =
    process.platform !== 'darwin' ||
    options.startedAtMs ||
    recordedMurcottdProcessIncarnation(recorded)
      ? undefined
      : ((await getPsProcessIdentityAsync(instance.pid))?.startedAtMs ?? null)
  // Wall-clock drift alone cannot prove PID reuse.
  const identity = compareMurcottdProcessIdentity(
    instance.pid,
    recorded,
    startedAtMs === undefined ? options : { ...options, startedAtMs: () => startedAtMs }
  )
  return identity === 'differs' ? 'exited' : identity === 'unproven' ? 'unverifiable' : 'live'
}

/** Recover incarnation data from the lock for older clients that omit it. */
function recordedIdentity(instance: MurcottdManagedStopInstance): MurcottdRecordedIdentity {
  if (recordedMurcottdProcessIncarnation(instance)) {
    return instance
  }
  let record: MurcottdRecordedIdentity | null = null
  try {
    record = readMurcottdInstanceLockNaming(instance)
  } catch {
    return instance
  }
  if (!record) {
    return instance
  }
  return { ...instance, ...recordedMurcottdProcessIncarnation(record), identity: record.identity }
}

export async function completeMurcottdManagedStop(
  input: MurcottdManagedStopRequest,
  options: MurcottdManagedStopCompletionOptions = {}
): Promise<MurcottdManagedStopVerdict> {
  const request = MurcottdManagedStopRequestSchema.parse(input)
  const attempts = options.attempts ?? MURCOTTD_STOP_COMPLETION_POLL_ATTEMPTS
  if (!Number.isSafeInteger(attempts) || attempts < 1 || attempts > 240) {
    throw new Error('murcottd_managed_stop_invalid_attempts')
  }
  const completed = (): 'exited' => {
    persistMurcottdCompletedStopReceipt(request, (options.now ?? (() => new Date()))())
    return 'exited'
  }
  const recorded = recordedIdentity(request.instance)
  let verdict = await observeInstance(request.instance, recorded, options)
  if (verdict !== 'live') {
    return verdict === 'exited' ? completed() : verdict
  }
  if (!lockStillNamesInstance(request.instance)) {
    // A live process that relinquished its lock is no longer ours to address.
    return 'unverifiable'
  }
  if (readMurcottdManagedStopDecision(request) === 'canceled') {
    return 'live'
  }
  const requestPath = murcottdManagedStopRequestPath(request.instance)
  if (!existingRequestMatches(requestPath, request)) {
    return 'unverifiable'
  }
  if (!writeDurableSecureJsonFile(requestPath, request)) {
    throw new Error('murcottd_managed_stop_request_permissions_unconfirmed')
  }
  // A cancel between the first check and write had no request file to remove.
  if (readMurcottdManagedStopDecision(request) === 'canceled') {
    withdrawMurcottdManagedStopRequest(request)
    return 'live'
  }
  for (let attempt = 0; attempt < attempts; attempt++) {
    await (options.sleep ?? (() => delay(MURCOTTD_STOP_COMPLETION_POLL_MS)))()
    verdict = await observeInstance(request.instance, recorded, options)
    if (verdict !== 'live') {
      return verdict === 'exited' ? completed() : verdict
    }
  }
  return 'live'
}

function lockStillNamesInstance(instance: MurcottdManagedStopInstance): boolean {
  try {
    return murcottdInstanceLockNames(instance)
  } catch {
    return false
  }
}

function existingRequestMatches(path: string, request: MurcottdManagedStopRequest): boolean {
  try {
    return (
      murcottdManagedStopRequestKey(readMurcottdManagedStopRequest(path)) ===
      murcottdManagedStopRequestKey(request)
    )
  } catch (error) {
    return hasErrorCode(error, 'ENOENT')
  }
}
