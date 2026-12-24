// Decorate logged errors with a bounded redacted host tail, never telemetry; missing host evidence preserves the original failure.
import { redactString } from '../../../shared/observability/redactor'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MURCOTTD_LOG_FILENAME } from './murcottd-remote-host-support'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import {
  murcottdWindowsSlotOpCommand,
  readMurcottdWindowsEncodedAnswer
} from './murcottd-remote-windows-node'
import { MURCOTTD_WINDOWS_LOG_TAIL_MARKER } from '../host-state/murcottd-windows-host-script'
import type { MurcottdRemoteExecTarget } from './murcottd-remote-runtime-control'

export const MURCOTTD_LOG_TAIL_LINES = 40
export const MURCOTTD_LOG_TAIL_MAX_BYTES = 8 * 1024
// Error decoration must not add an unbounded delay.
const MURCOTTD_LOG_TAIL_TIMEOUT_MS = 10_000

export function murcottdLogTailCommand(host: RemoteHostPlatform, slotDir: string): string {
  const log = joinRemotePath(host, slotDir, MURCOTTD_LOG_FILENAME)
  if (isWindowsRemoteHost(host)) {
    return murcottdWindowsSlotOpCommand(host, slotDir, 'log-tail', [
      log,
      String(MURCOTTD_LOG_TAIL_MAX_BYTES)
    ])
  }
  return `tail -c ${MURCOTTD_LOG_TAIL_MAX_BYTES} ${quotePosixShell(log)} 2>/dev/null || true`
}

export function parseMurcottdLogTail(host: RemoteHostPlatform, output: string): string | null {
  const raw = isWindowsRemoteHost(host)
    ? (readMurcottdWindowsEncodedAnswer(output, MURCOTTD_WINDOWS_LOG_TAIL_MARKER) ?? '')
    : output
  const bounded = Buffer.from(raw, 'utf8').subarray(-MURCOTTD_LOG_TAIL_MAX_BYTES).toString('utf8')
  const lines = bounded.replace(/\s+$/u, '').split(/\r?\n/u).slice(-MURCOTTD_LOG_TAIL_LINES)
  const tail = redactString(lines.join('\n'))
  return tail.trim() ? tail : null
}

async function readMurcottdLogTail(
  target: MurcottdRemoteExecTarget,
  slotDir: string
): Promise<string | null> {
  try {
    // Observe cancellation failures without reusing the already-aborted request signal.
    const output = await execCommand(target.conn, murcottdLogTailCommand(target.host, slotDir), {
      wrapCommand: target.host.commandDialect !== 'powershell',
      timeoutMs: MURCOTTD_LOG_TAIL_TIMEOUT_MS
    })
    return parseMurcottdLogTail(target.host, output)
  } catch (error) {
    console.warn('[ssh] Could not read the murcottd.log tail:', error)
    return null
  }
}

export async function withMurcottdLogTail(
  target: MurcottdRemoteExecTarget,
  slotDir: string,
  message: string
): Promise<string> {
  const tail = await readMurcottdLogTail(target, slotDir)
  return tail ? `${message}\nLast lines of murcottd.log:\n${tail}` : message
}
