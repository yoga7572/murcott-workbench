// SSH DefaultShell may be cmd.exe, PowerShell or Git Bash; commands must parse identically across all three.
import { currentMurcottdFence } from '../activation/murcottd-activation-fence-scope'
import { MURCOTTD_WINDOWS_FENCE_ARG } from '../host-state/murcottd-windows-host-fence-ops'
import {
  MURCOTTD_NODE_RUNTIME_DIR_PREFIX,
  MURCOTTD_NODE_RUNTIME_WINDOWS_EXECUTABLE,
  MURCOTTD_RUNTIMES_DIRNAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import {
  pinnedNodeRuntimeAsset,
  type NodeRuntimeTarget
} from '../../../shared/node-runtime/node-runtime-pin'
import { randomUUID } from 'node:crypto'
import type { MurcottdHostTransport } from './murcottd-host-transport'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import {
  joinRemotePath,
  normalizeWindowsRemotePath,
  remoteDirname,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'
import { quotePowerShellLiteral as powerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { MURCOTTD_WINDOWS_COMMAND_LINE_UNSAFE_CODE } from '../../murcottd/diagnostics/murcottd-host-unavailable'
import {
  MURCOTTD_WINDOWS_HOST_SCRIPT,
  MURCOTTD_WINDOWS_HOST_SCRIPT_FILENAME,
  MURCOTTD_WINDOWS_HOST_SCRIPT_PRESENT,
  type MurcottdWindowsHostOp
} from '../host-state/murcottd-windows-host-script'

const BARE_EXECUTABLE = /^[A-Za-z]:\/[A-Za-z0-9._+~/-]+$/u
// Leading digits are quoted: PowerShell would read `1e5` as a number and pass `100000`.
const BARE_ARGUMENT = /^[A-Za-z-][A-Za-z0-9._:+/=-]*$/u
// Match absolute drive paths and ordinary UNC shares without rewriting device prefixes or arbitrary strings.
const WINDOWS_PATH_ARGUMENT =
  /^(?:[A-Za-z]:[/\\]|(?:\\\\|\/\/)(?![?.](?:[/\\]|$))[^/\\]+[/\\][^/\\]+(?:[/\\]|$))/u
// cmd.exe expands %; PowerShell expands $, backticks and typographic quotes inside double quotes.
const UNQUOTABLE = /["%$`\r\n\u201C\u201D\u201E\u2018\u2019\u201A\u201B]/u

export class MurcottdWindowsCommandLineError extends Error {
  readonly code = MURCOTTD_WINDOWS_COMMAND_LINE_UNSAFE_CODE
  constructor(value: string) {
    super(
      `Murcott cannot pass ${JSON.stringify(value)} to node.exe on this Windows host: it contains ` +
        'a character cmd.exe or PowerShell would expand.'
    )
    this.name = 'MurcottdWindowsCommandLineError'
  }
}

function hasUnsafeCharacter(value: string): boolean {
  return value.includes('\0') || UNQUOTABLE.test(value)
}

function normalizeWindowsArgument(value: string): string {
  return WINDOWS_PATH_ARGUMENT.test(value) ? normalizeWindowsRemotePath(value) : value
}

function quotedArgument(value: string): string {
  if (BARE_ARGUMENT.test(value)) {
    return value
  }
  // A trailing backslash would escape the closing quote for CommandLineToArgvW.
  if (value === '' || hasUnsafeCharacter(value) || value.endsWith('\\')) {
    throw new MurcottdWindowsCommandLineError(value)
  }
  return `"${value}"`
}

function isStandaloneWindowsMurcottdExecutable(program: string): boolean {
  const lower = program.toLowerCase()
  return lower === 'murcottd.exe' || lower.endsWith('/murcottd.exe')
}

export function murcottdWindowsNodeCommandLine(
  executable: string,
  args: readonly string[]
): string {
  const program = normalizeWindowsRemotePath(executable)
  const normalizedArgs = args.map(normalizeWindowsArgument)
  const standalone = isStandaloneWindowsMurcottdExecutable(program)
  const argv = normalizedArgs.map(quotedArgument)
  if (!standalone && BARE_EXECUTABLE.test(program)) {
    return [program, ...argv].join(' ')
  }
  // The inner line is single-quoted PowerShell inside one double-quoted argument both shells keep.
  for (const value of [program, ...normalizedArgs]) {
    if (value === '' || hasUnsafeCharacter(value)) {
      throw new MurcottdWindowsCommandLineError(value)
    }
  }
  // Compiled standalone Bun binaries honor BUN_BE_BUN/BUN_OPTIONS; scrub both across cmd.exe & PowerShell.
  const scrubPrefix = standalone
    ? ['Remove-Item', 'Env:BUN_BE_BUN,Env:BUN_OPTIONS', '-ErrorAction', 'SilentlyContinue;']
    : []
  const inner = [...scrubPrefix, '&', ...[program, ...normalizedArgs].map(powerShellLiteral)].join(
    ' '
  )
  return `powershell.exe -NoProfile -NonInteractive -Command "${inner}"`
}

export function murcottdRemoteBaseDir(host: RemoteHostPlatform, remoteHome: string): string {
  return joinRemotePath(host, remoteHome, RELAY_REMOTE_DIR)
}

export function murcottdWindowsBaseDir(host: RemoteHostPlatform, slotDir: string): string {
  return remoteDirname(slotDir, host)
}

export function murcottdWindowsPinnedNodePath(host: RemoteHostPlatform, baseDir: string): string {
  const target: NodeRuntimeTarget = host.arch === 'arm64' ? 'win32-arm64' : 'win32-x64'
  return joinRemotePath(
    host,
    baseDir,
    MURCOTTD_RUNTIMES_DIRNAME,
    `${MURCOTTD_NODE_RUNTIME_DIR_PREFIX}${pinnedNodeRuntimeAsset(target).executableSha256}`,
    MURCOTTD_NODE_RUNTIME_WINDOWS_EXECUTABLE
  )
}

function murcottdWindowsHostScriptPath(host: RemoteHostPlatform, baseDir: string): string {
  return joinRemotePath(host, baseDir, MURCOTTD_WINDOWS_HOST_SCRIPT_FILENAME)
}

export function murcottdWindowsHostOpCommand(
  host: RemoteHostPlatform,
  baseDir: string,
  op: MurcottdWindowsHostOp,
  args: readonly string[]
): string {
  const fence = currentMurcottdFence()
  return murcottdWindowsNodeCommandLine(murcottdWindowsPinnedNodePath(host, baseDir), [
    murcottdWindowsHostScriptPath(host, baseDir),
    ...(fence ? [MURCOTTD_WINDOWS_FENCE_ARG, fence.lockDir, fence.token] : []),
    op,
    ...args
  ])
}

export function murcottdWindowsSlotOpCommand(
  host: RemoteHostPlatform,
  slotDir: string,
  op: MurcottdWindowsHostOp,
  args: readonly string[]
): string {
  return murcottdWindowsHostOpCommand(host, murcottdWindowsBaseDir(host, slotDir), op, args)
}

export function murcottdWindowsHomeOpCommand(
  host: RemoteHostPlatform,
  remoteHome: string,
  op: MurcottdWindowsHostOp,
  args: readonly string[]
): string {
  return murcottdWindowsHostOpCommand(host, murcottdRemoteBaseDir(host, remoteHome), op, args)
}

const stagedHostScripts = new WeakMap<MurcottdHostTransport, Set<string>>()

/** Content-addressed scripts publish atomically so concurrent readers never see truncated code. */
export async function installMurcottdWindowsHostScript(
  target: { conn: MurcottdHostTransport; host: RemoteHostPlatform; signal?: AbortSignal },
  baseDir: string
): Promise<void> {
  const scriptPath = murcottdWindowsHostScriptPath(target.host, baseDir)
  const staged = stagedHostScripts.get(target.conn) ?? new Set<string>()
  stagedHostScripts.set(target.conn, staged)
  if (staged.has(scriptPath)) {
    return
  }
  // Run staged host-script ops rather than inline code.
  const runOp = async (
    script: string,
    op: MurcottdWindowsHostOp,
    args: string[]
  ): Promise<boolean> => {
    const command = murcottdWindowsNodeCommandLine(
      murcottdWindowsPinnedNodePath(target.host, baseDir),
      [script, op, ...args]
    )
    const answer = await execCommand(target.conn, command, {
      wrapCommand: false,
      signal: target.signal
    }).catch((error: unknown) => {
      if (
        op !== 'script-present' ||
        target.signal?.aborted ||
        (error instanceof Error && error.name === 'AbortError') ||
        isUnconfirmedSshCommandTermination(error)
      ) {
        throw error
      }
      return ''
    })
    return answer.trim().split(/\r?\n/u).at(-1) === MURCOTTD_WINDOWS_HOST_SCRIPT_PRESENT
  }
  if (!(await runOp(scriptPath, 'script-present', []))) {
    const partial = `${scriptPath}.${randomUUID()}.partial`
    await target.conn.writeFile(partial, MURCOTTD_WINDOWS_HOST_SCRIPT, {
      hostPlatform: target.host,
      signal: target.signal
    })
    if (!(await runOp(partial, 'script-install', [scriptPath]))) {
      throw new Error(`Could not stage the murcottd host script at ${scriptPath}.`)
    }
  }
  staged.add(scriptPath)
}

export function readMurcottdWindowsEncodedAnswer(output: string, marker: string): string | null {
  const line = output
    .split(/\r?\n/u)
    .map((candidate) => candidate.trim())
    .findLast((candidate) => candidate === marker || candidate.startsWith(`${marker} `))
  if (line === undefined) {
    return null
  }
  const encoded = line.slice(marker.length).trim()
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded)) {
    return null
  }
  return Buffer.from(encoded, 'base64').toString('utf8')
}
