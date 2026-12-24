import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { constants } from 'node:os'
import { spawnProcess } from '@murcott/process-host'
import {
  isBunCompiledExecutable,
  resolveMurcottdInstallRoot
} from '../host-runtime/murcottd-app-paths'
import { MURCOTTD_EXIT_CONFIGURATION } from '../serve-startup/murcottd-configuration-exit'
import {
  MURCOTTD_NODE_RUNTIME_MARKER_FILENAME,
  MURCOTTD_SERVER_TARGET_FILENAME,
  MURCOTTD_VERSION_FILENAME,
  murcottdNodeRuntimeRelativePath
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { murcottdStandaloneExecutable } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { NODE_RUNTIME_PIN, nodeRuntimeAsset } from '../../../shared/node-runtime/node-runtime-pin'

export class MurcottdBundledRuntimeError extends Error {}
export const MURCOTTD_BUNDLED_LAUNCHER_ENV = 'MURCOTT_BUNDLED_LAUNCHER_CHANNEL'

/** Null for unpackaged entries; reject torn/foreign runtime references in packaged slots. */
export function resolveBundledMurcottdRuntime(directory: string): string | null {
  const markerPath = join(directory, MURCOTTD_NODE_RUNTIME_MARKER_FILENAME)
  const targetPath = join(directory, MURCOTTD_SERVER_TARGET_FILENAME)
  const hasMarker = existsSync(markerPath)
  const hasTarget = existsSync(targetPath)
  if (!hasMarker && isBunCompiledExecutable()) {
    return join(directory, murcottdStandaloneExecutable(process.platform))
  }
  if (!hasMarker && !hasTarget) {
    if (!existsSync(join(directory, MURCOTTD_VERSION_FILENAME))) {
      return null
    }
  }
  if (!hasTarget) {
    throw new MurcottdBundledRuntimeError('The bundled Murcott runtime target is missing')
  }
  if (!hasMarker) {
    throw new MurcottdBundledRuntimeError('The bundled Murcott runtime reference is missing')
  }
  const target = readFileSync(targetPath, 'utf8').trim()
  // Compat targets use the same Node version built for older glibc.
  const asset = nodeRuntimeAsset(target)
  if (!asset) {
    throw new MurcottdBundledRuntimeError(
      `The bundled Murcott runtime target is invalid: ${target}`
    )
  }
  const executableSha256 = readFileSync(markerPath, 'utf8').trim()
  // Validate the exact runtime pin: this marker becomes a path segment.
  if (executableSha256 !== asset.executableSha256) {
    throw new MurcottdBundledRuntimeError(
      `The bundled Murcott runtime reference does not name Node ${NODE_RUNTIME_PIN.version}`
    )
  }
  const runtime = join(directory, ...murcottdNodeRuntimeRelativePath(target, executableSha256))
  if (!existsSync(runtime)) {
    throw new MurcottdBundledRuntimeError('The bundled Murcott runtime is missing')
  }
  return runtime
}

export function resolveBundledMurcottdSlot(script = process.argv[1]): string {
  return resolveMurcottdInstallRoot(
    isBunCompiledExecutable(script) ? script : script && realpathSync(script)
  )
}

export function isRunningAsBundledMurcottdRuntime(directory: string): boolean {
  const runtime = resolveBundledMurcottdRuntime(directory)
  return runtime !== null && realpathSync(process.execPath) === realpathSync(runtime)
}

/** Reject substituted runtimes before opening profile state. */
export function assertMurcottdServerRuntime(): void {
  if (isBunCompiledExecutable()) {
    return
  }
  // Older node:sqlite builds truncate operation keys at the first NUL (nodejs/node#61954).
  const [major, minor] = process.versions.node.split('.').map(Number)
  const supported = (major === 24 && minor >= 16) || (major === 26 && minor >= 1) || major > 26
  if (!supported) {
    throw new MurcottdBundledRuntimeError(
      `The Murcott server cannot use Node.js ${process.versions.node}. Use Node.js 24.16 or later in the 24.x line, or Node.js 26.1 or newer.`
    )
  }
  const directory = resolveBundledMurcottdSlot()
  const runtime = resolveBundledMurcottdRuntime(directory)
  if (runtime && !isRunningAsBundledMurcottdRuntime(directory)) {
    throw new MurcottdBundledRuntimeError(
      'Start the Murcott server with its bundled Node.js runtime'
    )
  }
  if (runtime && process.versions.node !== NODE_RUNTIME_PIN.version) {
    throw new MurcottdBundledRuntimeError(
      `The bundled Murcott runtime must be Node ${NODE_RUNTIME_PIN.version}`
    )
  }
}

/** Hand old service commands to pinned Node before they can open profile state. */
export function handoffToBundledMurcottd(): boolean {
  const script = process.argv[1]
  if (!script) {
    return false
  }
  const entry = realpathSync(script)
  const runtime = resolveBundledMurcottdRuntime(dirname(entry))
  if (!runtime) {
    return false
  }
  if (realpathSync(process.execPath) === realpathSync(runtime)) {
    if (process.versions.node !== NODE_RUNTIME_PIN.version) {
      throw new MurcottdBundledRuntimeError(
        `The bundled Murcott runtime must be Node ${NODE_RUNTIME_PIN.version}`
      )
    }
    return false
  }
  const child = spawnProcess({
    program: runtime,
    args: [entry, ...process.argv.slice(2)],
    env: { ...process.env, [MURCOTTD_BUNDLED_LAUNCHER_ENV]: '1' },
    // Detach so Windows child jobs cannot kill the runtime before launcher-disconnect cleanup.
    detached: true,
    stdio: ['inherit', 'inherit', 'inherit', 'ipc']
  })
  // Node resets nohup; stop through INT/TERM or owner loss instead.
  const ignoreHangup = (): void => {}
  if (process.platform !== 'win32') {
    process.on('SIGHUP', ignoreHangup)
  }
  const forwards = (['SIGINT', 'SIGTERM'] as const).map((signal) => {
    const forward = (): void => {
      if (process.platform === 'win32') {
        // Detached Windows children have their own console; disconnect allows durable shutdown.
        if (child.connected) {
          child.disconnect()
        }
      } else {
        child.kill(signal)
      }
    }
    process.on(signal, forward)
    return { signal, forward }
  })
  const cleanup = (): void => {
    process.off('SIGHUP', ignoreHangup)
    for (const { signal, forward } of forwards) {
      process.off(signal, forward)
    }
  }
  child.once('error', (error) => {
    cleanup()
    console.error('murcottd: could not start the bundled runtime:', error.message)
    process.exit(MURCOTTD_EXIT_CONFIGURATION)
  })
  child.once('exit', (code, signal) => {
    cleanup()
    if (signal && process.platform !== 'win32') {
      process.kill(process.pid, signal)
      return
    }
    process.exit(code ?? (signal ? 128 + constants.signals[signal] : 1))
  })
  return true
}
