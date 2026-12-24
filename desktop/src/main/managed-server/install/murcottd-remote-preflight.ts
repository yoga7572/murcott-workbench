import { randomUUID } from 'node:crypto'
import { MURCOTTD_NODE_RUNTIME_IDENTITY } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-node-runtime-identity'
import { MURCOTTD_NODE_RUNTIME_MARKER_FILENAME } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import {
  MURCOTTD_PROFILE_PREFLIGHT_FLAG,
  MURCOTTD_PROFILE_PREFLIGHT_TIMEOUT_MS,
  MURCOTTD_RECORD_STARTUP_QUALIFICATION_ENV,
  parseMurcottdProfilePreflight,
  type MurcottdPreflightRuntimeIdentity,
  type MurcottdProfilePreflightResponse
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-profile-preflight'
import { assertPosixMurcottdHost } from './murcottd-remote-host-support'
import {
  murcottdWindowsNodeCommandLine,
  murcottdWindowsSlotOpCommand,
  readMurcottdWindowsEncodedAnswer
} from './murcottd-remote-windows-node'
import { readWindowsMurcottdSlotEntry } from './murcottd-remote-launch-windows'
import { MURCOTTD_WINDOWS_RUNTIME_MARKER } from '../host-state/murcottd-windows-host-script'
import {
  murcottdNodeSlotRuntimeCommand,
  selectMurcottdSlotEntryCommand
} from './murcottd-remote-runtime'
import { execCommand, isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { SYSTEM_SSH_TRANSPORT_EXIT_CODE } from '../../ssh/system-transport/system-ssh-operation-lifecycle'
import { errorMessage } from '../../../shared/errors/error-message'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import type { MurcottdHostTransport } from './murcottd-host-transport'

/** The preflight timed out or lost its channel before the host answered, so it proves nothing about the host. */
export class MurcottdPreflightUnansweredError extends Error {
  constructor(cause: unknown) {
    super(errorMessage(cause), { cause })
    this.name = 'MurcottdPreflightUnansweredError'
  }
}

export function murcottdProfilePreflightCommand(
  host: RemoteHostPlatform,
  directory: string,
  nonce: string,
  probeDaemonsUnder?: string,
  recordStartupQualification = false
): string {
  assertPosixMurcottdHost(host)
  const standalone = quotePosixShell(
    joinRemotePath(host, directory, MURCOTTD_STANDALONE_POSIX_EXECUTABLE)
  )
  // New candidates use either a standalone binary or pinned Node; host Node fallback could mask an incomplete slot.
  const marker = quotePosixShell(
    joinRemotePath(host, directory, MURCOTTD_NODE_RUNTIME_MARKER_FILENAME)
  )
  const launch = [
    'MURCOTT_BACKGROUND_LAUNCH=1',
    ...(recordStartupQualification ? [`${MURCOTTD_RECORD_STARTUP_QUALIFICATION_ENV}=1`] : []),
    '"$murcottd_runtime"',
    '${murcottd_entry:+"$murcottd_entry"}',
    MURCOTTD_PROFILE_PREFLIGHT_FLAG,
    quotePosixShell(nonce),
    ...(probeDaemonsUnder === undefined ? [] : [quotePosixShell(probeDaemonsUnder)])
  ].join(' ')
  return (
    `if [ -x ${standalone} ]; then murcottd_runtime=${standalone}; murcottd_entry=; ` +
    `elif [ -e ${marker} ]; then ${murcottdNodeSlotRuntimeCommand(host, directory)}${selectMurcottdSlotEntryCommand(host, directory)}; ` +
    `else exit 78; fi; unset BUN_BE_BUN BUN_OPTIONS; ${launch}`
  )
}

/** Qualify the candidate; given the served data root, it also names the daemon generations alive there. */
export async function preflightInstalledMurcottd(options: {
  conn: MurcottdHostTransport
  host: RemoteHostPlatform
  remoteInstallDir: string
  probeDaemonsUnder?: string
  /** POSIX only: the candidate records its startup qualification once its full check passes. */
  recordStartupQualification?: boolean
  fullVersion: string
  /** Override for cross-version updates whose bundled Node differs from the running build's pin. */
  expectedRuntimeIdentity?: MurcottdPreflightRuntimeIdentity
  signal?: AbortSignal
}): Promise<MurcottdProfilePreflightResponse> {
  const nonce = randomUUID()
  const command = isWindowsRemoteHost(options.host)
    ? await windowsMurcottdProfilePreflightCommand(options, nonce)
    : murcottdProfilePreflightCommand(
        options.host,
        options.remoteInstallDir,
        nonce,
        options.probeDaemonsUnder,
        options.recordStartupQualification
      )
  const output = await execPreflightCommand(options.conn, command, {
    signal: options.signal,
    timeoutMs: MURCOTTD_PROFILE_PREFLIGHT_TIMEOUT_MS,
    wrapCommand: !isWindowsRemoteHost(options.host)
  })
  return parseMurcottdProfilePreflight(
    output,
    nonce,
    options.expectedRuntimeIdentity ?? [
      MURCOTTD_NODE_RUNTIME_IDENTITY,
      { runtime: 'bun', runtimeVersion: '*' }
    ],
    options.fullVersion
  )
}

async function execPreflightCommand(
  conn: MurcottdHostTransport,
  command: string,
  options: NonNullable<Parameters<typeof execCommand>[2]>
): Promise<string> {
  const systemSsh = conn.usesSystemSshTransport?.() === true
  try {
    return await execCommand(conn, command, options)
  } catch (error) {
    // Only the remote command's own exit is the host's answer; OpenSSH exits 255 for itself.
    const hostExited =
      isSshCommandExitError(error) &&
      !(systemSsh && error.exitCode === SYSTEM_SSH_TRANSPORT_EXIT_CODE)
    if (hostExited || options.signal?.aborted) {
      throw error
    }
    throw new MurcottdPreflightUnansweredError(error)
  }
}

// Windows uses plain argv; murcottd opens no window and needs no background-launch environment.
async function windowsMurcottdProfilePreflightCommand(
  options: {
    conn: MurcottdHostTransport
    host: RemoteHostPlatform
    remoteInstallDir: string
    probeDaemonsUnder?: string
    signal?: AbortSignal
  },
  nonce: string
): Promise<string> {
  const { host, remoteInstallDir } = options
  const slotAnswer = await execPreflightCommand(
    options.conn,
    murcottdWindowsSlotOpCommand(host, remoteInstallDir, 'slot-runtime', [remoteInstallDir]),
    { signal: options.signal, wrapCommand: false }
  )
  const runtime = readMurcottdWindowsEncodedAnswer(slotAnswer, MURCOTTD_WINDOWS_RUNTIME_MARKER)
  if (!runtime) {
    throw new Error('The Windows host did not name the runtime this murcottd slot needs.')
  }
  const slotEntry = readWindowsMurcottdSlotEntry(slotAnswer, host, remoteInstallDir)
  return murcottdWindowsNodeCommandLine(runtime, [
    ...(slotEntry ? [slotEntry] : []),
    MURCOTTD_PROFILE_PREFLIGHT_FLAG,
    nonce,
    ...(options.probeDaemonsUnder === undefined ? [] : [options.probeDaemonsUnder])
  ])
}
