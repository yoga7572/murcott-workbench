// Readiness and instance-lock records must agree before the slot's own build requests a stop.
import { randomUUID } from 'node:crypto'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  selectMurcottdSlotEntryCommand,
  selectMurcottdSlotRuntimeCommand
} from '../install/murcottd-remote-runtime'
import { readWindowsMurcottdSlotEntry } from '../install/murcottd-remote-launch-windows'
import {
  parseMurcottdReadinessWaitOutput,
  readMurcottdReadinessNowCommand
} from '../install/murcottd-remote-readiness-wait'
import { execMurcottdRemote } from '../install/murcottd-remote-runtime-control'
import { readBoundedMurcottdRemoteRecord } from '../install/murcottd-remote-record-file'
import { murcottdSlotDir, type MurcottdSlotOptions } from '../activation/murcottd-recovery-slot'
import { isWindowsRemoteHost, joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'
import {
  murcottdWindowsNodeCommandLine,
  murcottdWindowsSlotOpCommand,
  readMurcottdWindowsEncodedAnswer
} from '../install/murcottd-remote-windows-node'
import { MURCOTTD_WINDOWS_RUNTIME_MARKER } from '../host-state/murcottd-windows-host-script'
import { MURCOTTD_LOCK_FILE_NAME } from '../../murcottd/instance-lock/murcottd-instance-lock'
import { parseMurcottdInstanceLockRecord } from '../../murcottd/instance-lock/murcottd-instance-lock-record'
import {
  MURCOTTD_CANCEL_MANAGED_STOP_FLAG,
  MURCOTTD_COMPLETE_MANAGED_STOP_FLAG,
  MURCOTTD_MANAGED_STOP_REQUEST_FILE_FLAG,
  MURCOTTD_STOP_REQUESTS_CAPABILITY,
  MurcottdManagedStopCancellationSchema,
  MurcottdManagedStopCompletionSchema,
  type MurcottdManagedStopCancellation,
  type MurcottdManagedStopCompletion,
  type MurcottdManagedStopContext,
  type MurcottdManagedStopRequest
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'

const LOCK_RECORD_MAX_BYTES = 64 * 1024

export class MurcottdManagedStopDispatchExpiredError extends Error {
  constructor() {
    super('The admission fence went stale before the stop could be sent. Murcottd keeps serving.')
  }
}

export function createMurcottdManagedStopRequest(
  context: MurcottdManagedStopContext,
  transactionId: string,
  admissionDeadline?: number
): MurcottdManagedStopRequest {
  const request = { ...context, transactionId, retireIdleDaemon: true as const }
  return admissionDeadline === undefined
    ? { ...request, schemaVersion: 1 }
    : { ...request, schemaVersion: 2, admissionDeadline }
}

export type MurcottdManagedStopTarget =
  | { state: 'ready'; context: MurcottdManagedStopContext; fencedManagedStop: boolean }
  | { state: 'refused'; verdict: 'unverifiable'; code: string; reason: string }

function refused(code: string, reason: string): MurcottdManagedStopTarget {
  return { state: 'refused', verdict: 'unverifiable', code, reason }
}

export async function readRemoteMurcottdManagedStopTarget(
  options: MurcottdSlotOptions,
  version: string
): Promise<MurcottdManagedStopTarget> {
  const slotDir = murcottdSlotDir(options, version)
  const readiness = parseMurcottdReadinessWaitOutput(
    options.host,
    await execMurcottdRemote(options, readMurcottdReadinessNowCommand(options.host, slotDir))
  )
  if (readiness.state !== 'ready' || !readiness.readiness.health) {
    return refused(
      'murcottd_managed_stop_readiness_unverifiable',
      `murcottd ${version} has no readable readiness record, so the running instance is unknown.`
    )
  }
  const { health, runtimeId } = readiness.readiness
  if (health.stopRequests !== MURCOTTD_STOP_REQUESTS_CAPABILITY) {
    return refused(
      'murcottd_managed_stop_unsupported',
      `murcottd ${version} predates managed stop requests; it can only be stopped by signal.`
    )
  }
  const lockPath = joinRemotePath(options.host, options.userDataDir, MURCOTTD_LOCK_FILE_NAME)
  const lockRead = await readBoundedMurcottdRemoteRecord(options, lockPath, LOCK_RECORD_MAX_BYTES)
  const lock = lockRead.state === 'present' ? parseMurcottdInstanceLockRecord(lockRead.raw) : null
  if (!lock || lock.pid !== health.pid || !runtimeId) {
    return refused(
      'murcottd_managed_stop_instance_unverifiable',
      `The instance lock does not name the murcottd ${version} that published readiness.`
    )
  }
  return {
    state: 'ready',
    fencedManagedStop: health.fencedManagedStop === true,
    context: {
      version,
      runtimeId,
      instance: {
        pid: lock.pid,
        startedAtMs: lock.startedAtMs,
        // Newer slots use boot/start ticks to avoid wall-clock drift; older readers drop them.
        ...(lock.linuxStartTicks && lock.bootId
          ? { linuxStartTicks: lock.linuxStartTicks, bootId: lock.bootId }
          : {}),
        nonce: lock.nonce,
        lockPath
      }
    }
  }
}

export async function completeRemoteMurcottdManagedStop(
  options: MurcottdSlotOptions,
  request: MurcottdManagedStopRequest,
  stillFenced?: () => boolean
): Promise<MurcottdManagedStopCompletion> {
  const beforeDispatch =
    stillFenced &&
    (() => {
      if (!stillFenced()) {
        throw new MurcottdManagedStopDispatchExpiredError()
      }
    })
  return MurcottdManagedStopCompletionSchema.parse(
    await runSlotCommand(options, request, MURCOTTD_COMPLETE_MANAGED_STOP_FLAG, beforeDispatch)
  )
}

export async function cancelRemoteMurcottdManagedStop(
  options: MurcottdSlotOptions,
  request: MurcottdManagedStopRequest
): Promise<MurcottdManagedStopCancellation> {
  return MurcottdManagedStopCancellationSchema.parse(
    await runSlotCommand(options, request, MURCOTTD_CANCEL_MANAGED_STOP_FLAG)
  )
}

// The slot's own build owns its stop-request format.
async function runSlotCommand(
  options: MurcottdSlotOptions,
  request: MurcottdManagedStopRequest,
  flag: string,
  beforeDispatch?: () => void
): Promise<unknown> {
  const slotDir = murcottdSlotDir(options, request.version)
  const output = isWindowsRemoteHost(options.host)
    ? await runWindowsSlotCommand(options, slotDir, request, flag, beforeDispatch)
    : await execMurcottdRemote(
        options,
        `${selectMurcottdSlotRuntimeCommand(options.host, slotDir, options.nodePath)} && ` +
          `${selectMurcottdSlotEntryCommand(options.host, slotDir)}; ` +
          `unset BUN_BE_BUN BUN_OPTIONS; ` +
          `"$murcottd_runtime" \${murcottd_entry:+"$murcottd_entry"} ${flag} ${quotePosixShell(JSON.stringify(request))}`,
        options.signal,
        beforeDispatch
      )
  const line = output
    .trim()
    .split('\n')
    .findLast((candidate) => candidate.trim().startsWith('{'))
  if (!line) {
    throw new Error('murcottd managed stop command returned no verifiable answer')
  }
  const parsed: unknown = JSON.parse(line)
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('murcottd managed stop command returned no verifiable answer')
  }
  if (!('transactionId' in parsed) || parsed.transactionId !== request.transactionId) {
    throw new Error('murcottd managed stop command answered another transaction')
  }
  if (
    request.schemaVersion === 2 &&
    (!('schemaVersion' in parsed) ||
      parsed.schemaVersion !== 2 ||
      !('admissionDeadline' in parsed) ||
      parsed.admissionDeadline !== request.admissionDeadline)
  ) {
    throw new Error('murcottd managed stop command did not confirm the admission deadline')
  }
  if (
    request.schemaVersion === 2 &&
    flag === MURCOTTD_CANCEL_MANAGED_STOP_FLAG &&
    (!('outcome' in parsed) || (parsed.outcome !== 'canceled' && parsed.outcome !== 'dispatched'))
  ) {
    throw new Error('murcottd managed stop command did not confirm the stop decision')
  }
  return parsed
}

// Stage JSON on Windows to avoid two command-line quoting layers.
async function runWindowsSlotCommand(
  options: MurcottdSlotOptions,
  slotDir: string,
  request: MurcottdManagedStopRequest,
  flag: string,
  beforeDispatch?: () => void
): Promise<string> {
  const slotAnswer = await execMurcottdRemote(
    options,
    murcottdWindowsSlotOpCommand(options.host, slotDir, 'slot-runtime', [slotDir])
  )
  const runtime = readMurcottdWindowsEncodedAnswer(slotAnswer, MURCOTTD_WINDOWS_RUNTIME_MARKER)
  if (!runtime) {
    throw new Error('The Windows host did not name the runtime this murcottd slot needs.')
  }
  const entry = readWindowsMurcottdSlotEntry(slotAnswer, options.host, slotDir)
  const staged = joinRemotePath(
    options.host,
    slotDir,
    `.murcottd-stop-command-${randomUUID()}.json`
  )
  let removeStaged = true
  try {
    await options.conn.writeFile(staged, JSON.stringify(request), {
      hostPlatform: options.host,
      signal: options.signal
    })
    return await execMurcottdRemote(
      options,
      murcottdWindowsNodeCommandLine(runtime, [
        ...(entry ? [entry] : []),
        flag,
        MURCOTTD_MANAGED_STOP_REQUEST_FILE_FLAG,
        staged
      ]),
      options.signal,
      beforeDispatch
    )
  } catch (error) {
    // Unconfirmed commands may still be reading the staged request.
    removeStaged = !isUnconfirmedSshCommandTermination(error)
    throw error
  } finally {
    if (removeStaged) {
      await execMurcottdRemote(
        options,
        murcottdWindowsSlotOpCommand(options.host, slotDir, 'remove-file', [staged])
      ).catch(() => {})
    }
  }
}
