import { StringDecoder } from 'node:string_decoder'
import {
  MurcottdHostUnsupportedError,
  MurcottdStdioBridgeUnavailableError
} from '../../murcottd/diagnostics/murcottd-host-unavailable'
import { resolveMurcottdRemoteContext } from '../install/murcottd-remote-context'
import { murcottdWindowsHomeOpCommand } from '../install/murcottd-remote-windows-node'
import {
  murcottdBashStdioBridgeCommand,
  murcottdPosixStdioBridgeCommand,
  type MurcottdStdioBridgeMode
} from './murcottd-stdio-bridge-script'
import {
  MurcottdStdioBridgeDecoder,
  type MurcottdStdioBridgeSignal
} from './murcottd-stdio-bridge-stream'
import {
  isWslMurcottdHostTarget,
  type MurcottdHostTransport
} from '../install/murcottd-host-transport'
import type { RemoteCommandChannel } from '../install/remote-install-transport'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'
import { detectRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform-detection'

export type MurcottdStdioBridge = {
  command: string
  mode: MurcottdStdioBridgeMode
  wrapCommand: boolean
}

const MURCOTTD_STDIO_BRIDGE_CHECK_TIMEOUT_MS = 20_000
const MAX_STDERR_TAIL_CHARS = 2_000
// POSIX shells and cmd.exe report a command they cannot find with these.
const COMMAND_NOT_FOUND_EXITS: ReadonlySet<number | null> = new Set([127, 9009])

export async function resolveMurcottdStdioBridge(
  conn: MurcottdHostTransport,
  port: number
): Promise<MurcottdStdioBridge> {
  // WSL deploy already proved a POSIX Linux host; avoid redundant probing.
  if (isWslMurcottdHostTarget(conn.getTarget())) {
    return { command: murcottdBashStdioBridgeCommand(port), mode: 'raw', wrapCommand: true }
  }
  const host = await detectRemoteHostPlatform(conn)
  if (!host) {
    throw new MurcottdHostUnsupportedError(
      'Murcott’s server doesn’t support this SSH host’s platform.'
    )
  }
  if (!isWindowsRemoteHost(host)) {
    return { command: murcottdPosixStdioBridgeCommand(port), mode: 'raw', wrapCommand: true }
  }
  const target = conn.getTarget()
  // Stage this client's pinned node.exe/script because app updates may change them.
  const context = await resolveMurcottdRemoteContext(target, conn, undefined, host)
  return {
    command: murcottdWindowsHomeOpCommand(host, context.remoteHome, 'stdio-bridge', [String(port)]),
    mode: 'base64',
    wrapCommand: host.commandDialect !== 'powershell'
  }
}

export function openMurcottdStdioBridgeChannel(
  conn: MurcottdHostTransport,
  bridge: MurcottdStdioBridge
): Promise<RemoteCommandChannel> {
  return conn.exec(bridge.command, { wrapCommand: bridge.wrapCommand })
}

function closeQuietly(channel: RemoteCommandChannel): void {
  try {
    channel.close()
  } catch {}
}

/** Any sentinel proves the bridge executable, even if murcottd refuses connection. Only reported command-not-found proves permanent unsupported status; other failures stay unverifiable. */
export async function checkMurcottdStdioBridge(
  conn: MurcottdHostTransport,
  bridge: MurcottdStdioBridge,
  timeoutMs = MURCOTTD_STDIO_BRIDGE_CHECK_TIMEOUT_MS
): Promise<'running' | 'unverifiable'> {
  let channel: RemoteCommandChannel
  try {
    channel = await openMurcottdStdioBridgeChannel(conn, bridge)
  } catch {
    return 'unverifiable'
  }
  const decoder = new MurcottdStdioBridgeDecoder(bridge.mode)
  let stderr = ''
  const stderrDecoder = new StringDecoder('utf8')
  let exitCode: number | null = null
  return new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => settle('unverifiable'), timeoutMs)
    function settle(verdict: 'running' | 'unverifiable' | Error): void {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      closeQuietly(channel)
      decoder.destroy()
      if (verdict instanceof Error) {
        reject(verdict)
      } else {
        resolve(verdict)
      }
    }
    const unavailable = (detail: string): Error =>
      new MurcottdStdioBridgeUnavailableError(
        `The SSH host could not run the stdio bridge for this host’s Murcott server: ${detail}`
      )
    decoder.on('signal', (signal: MurcottdStdioBridgeSignal) => {
      settle(signal === 'no-node' ? unavailable('no pinned Node runtime') : 'running')
    })
    decoder.on('error', () => settle('unverifiable'))
    decoder.resume()
    channel.pipe(decoder)
    channel.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + stderrDecoder.write(chunk)).slice(-MAX_STDERR_TAIL_CHARS)
    })
    channel.on('exit', (code: unknown) => {
      exitCode = typeof code === 'number' ? code : null
    })
    channel.on('close', () => {
      stderr += stderrDecoder.end()
      // Only command-not-found is permanent; lost channels or interrupted script/runtime execution prove nothing.
      settle(
        COMMAND_NOT_FOUND_EXITS.has(exitCode)
          ? unavailable(`exit ${exitCode}${stderr.trim() ? `: ${stderr.trim()}` : ''}`)
          : 'unverifiable'
      )
    })
    channel.on('error', () => settle('unverifiable'))
  })
}
