// Run app-side to keep materializers out of the CLI bundle. Prefer a userData murcottd slot;
// unsupported packaging/runtime/native conditions fall back to Electron with a diagnostic.
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runProcess } from '@murcott/process-host'
import { deleteEnvKeys } from '../../../shared/runtime/install-sibling-require'
import {
  NODE_RUNTIME_ASSETS,
  type ServerTarget
} from '../../../shared/node-runtime/node-runtime-pin'
import {
  MURCOTTD_SERVER_ENTRY_FILENAME,
  MURCOTTD_VERSION_FILENAME,
  murcottdNodeRuntimeRelativePath
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { murcottdStandaloneExecutable } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import {
  MURCOTTD_NATIVE_PREFLIGHT_FLAG,
  parseMurcottdNativePreflightReport
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-native-preflight-report'
import {
  SERVE_RUNTIME_ELECTRON,
  SERVE_RUNTIME_ENV,
  type ServeRuntimeSelection
} from '../../../shared/remote-runtime/serve-supervisor/murcottd-local-serve-selection'
import { resolveBundledMurcottdRuntime } from '../runtime-launch/murcottd-bundled-runtime'
import { detectNativeHostAbi, nativeSlotName } from '../native-runtime/native-host-abi'
import { materializeMurcottdArtifact } from '../artifact-slots/murcottd-artifact-materializer'
import { materializeCachedNodeRuntime } from '../../node-runtime/pinned-runtime-materializer'
import {
  copyVerifiedAppImageNodeRuntime,
  type AppImageNodeRuntime
} from '../../node-runtime/appimage-bundled-node-runtime'
import { serveProfileHasSshTargets } from '../profile-state/serve-profile-ssh-targets'
import { errorMessage } from '../../../shared/errors/error-message'

const NATIVE_PREFLIGHT_TIMEOUT_MS = 30_000

export type ServeRuntimeSelectionInput = {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  userDataPath: string
  templateDirs: readonly string[]
  hostTarget?: () => string
  materializeSlot?: typeof materializeMurcottdArtifact
  materializeRuntime?: typeof materializeCachedNodeRuntime
  /** Try the AppImage’s pinned Node before downloading. */
  bundledNodeRuntime?: AppImageNodeRuntime | null
  nativePreflight?: (runtime: string, entry: string) => Promise<string>
  profileHasSshTargets?: (userDataPath: string) => boolean
}

function isServerTarget(value: string): value is ServerTarget {
  return Object.keys(NODE_RUNTIME_ASSETS).includes(value)
}

function electron(reason: string): ServeRuntimeSelection {
  return { kind: 'electron', reason }
}

export async function selectServeRuntime(
  input: ServeRuntimeSelectionInput
): Promise<ServeRuntimeSelection> {
  const requested = input.env[SERVE_RUNTIME_ENV]
  if (requested === SERVE_RUNTIME_ELECTRON) {
    return { kind: 'electron', reason: null }
  }
  if (requested && requested !== 'murcottd') {
    return electron(`${SERVE_RUNTIME_ENV}=${requested} is neither murcottd nor electron`)
  }
  // Default to Electron for SSH targets until murcottd supports them; explicit murcottd selection overrides.
  const sshReason = requested ? null : profileSshReason(input)
  if (sshReason) {
    return electron(sshReason)
  }
  const target = (input.hostTarget ?? (() => nativeSlotName(detectNativeHostAbi())))()
  if (!isServerTarget(target)) {
    return electron(`no murcottd build exists for this host (${target})`)
  }
  const templateDir = input.templateDirs.find((candidate) => existsSync(candidate))
  if (!templateDir) {
    return electron('this Murcott install carries no murcottd template')
  }
  const cacheRoot = join(input.userDataPath, 'murcottd-artifacts')
  let slotDir: string
  let isStandalone = false
  try {
    slotDir = await (input.materializeSlot ?? materializeMurcottdArtifact)(target, {
      templateDir,
      cacheRoot
    })
    isStandalone = existsSync(join(slotDir, murcottdStandaloneExecutable(target)))
    if (!isStandalone) {
      await placeSlotRuntime(slotDir, target, cacheRoot, input)
    }
  } catch (error) {
    return electron(`the murcottd slot for ${target} could not be prepared: ${errorMessage(error)}`)
  }
  let runtime: string | null
  if (isStandalone) {
    runtime = join(slotDir, murcottdStandaloneExecutable(target))
  } else {
    try {
      runtime = resolveBundledMurcottdRuntime(slotDir)
    } catch (error) {
      return electron(`the murcottd slot is incomplete: ${errorMessage(error)}`)
    }
  }
  if (!runtime) {
    return electron('the murcottd slot names no pinned runtime')
  }
  const entry = isStandalone ? '' : join(slotDir, MURCOTTD_SERVER_ENTRY_FILENAME)
  const report = parseMurcottdNativePreflightReport(
    await (input.nativePreflight ?? runNativePreflight)(runtime, entry).catch(() => '')
  )
  if (!report) {
    return electron('murcottd did not answer its native preflight')
  }
  if (report.status === 'blocked' || report.status === 'degraded') {
    return electron(
      `murcottd cannot run terminals here (${report.status}: ${report.reason ?? 'unknown'})`
    )
  }
  return {
    kind: 'murcottd',
    runtime,
    entry,
    version: readFileSync(join(slotDir, MURCOTTD_VERSION_FILENAME), 'utf8').trim()
  }
}

function profileSshReason(input: ServeRuntimeSelectionInput): string | null {
  try {
    return (input.profileHasSshTargets ?? serveProfileHasSshTargets)(input.userDataPath)
      ? 'this profile has SSH targets, which murcottd cannot serve yet'
      : null
  } catch (error) {
    // Unknown/old-schema profiles may contain saved SSH targets; preserve Electron reachability.
    return `could not tell whether this profile has SSH targets, which murcottd cannot serve yet (${errorMessage(error)})`
  }
}

async function placeSlotRuntime(
  slotDir: string,
  target: ServerTarget,
  cacheRoot: string,
  {
    materializeRuntime = materializeCachedNodeRuntime,
    bundledNodeRuntime
  }: Pick<ServeRuntimeSelectionInput, 'materializeRuntime' | 'bundledNodeRuntime'>
): Promise<void> {
  const destination = join(
    slotDir,
    ...murcottdNodeRuntimeRelativePath(target, NODE_RUNTIME_ASSETS[target].executableSha256)
  )
  if (existsSync(destination)) {
    return
  }
  if (bundledNodeRuntime?.target === target) {
    try {
      await copyVerifiedAppImageNodeRuntime(bundledNodeRuntime, destination)
      return
    } catch (error) {
      console.error(`murcott serve: not using the bundled Node (${errorMessage(error)})`)
    }
  }
  const cached = await materializeRuntime(target, cacheRoot, { fetcher: fetch })
  mkdirSync(dirname(destination), { recursive: true })
  try {
    linkSync(cached, destination)
  } catch {
    copyFileSync(cached, destination)
    chmodSync(destination, 0o755)
  }
}

async function runNativePreflight(runtime: string, entry: string): Promise<string> {
  const env = entry ? undefined : { ...process.env }
  if (env) {
    deleteEnvKeys(env, ['BUN_BE_BUN', 'BUN_OPTIONS'])
  }
  const result = await runProcess({
    program: runtime,
    args: entry ? [entry, MURCOTTD_NATIVE_PREFLIGHT_FLAG] : [MURCOTTD_NATIVE_PREFLIGHT_FLAG],
    ...(env ? { env } : {}),
    timeoutMs: NATIVE_PREFLIGHT_TIMEOUT_MS
  })
  return result.stdout
}
