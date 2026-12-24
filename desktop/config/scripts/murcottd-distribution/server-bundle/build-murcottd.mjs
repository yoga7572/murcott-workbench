#!/usr/bin/env node
// Package the server separately from its compatibility launcher.
import { fork, spawnSync } from 'node:child_process'
import { build } from 'esbuild'
import {
  MURCOTTD_SERVER_BUILD_TARGET,
  MURCOTTD_CHILD_ENTRY_POINTS,
  MURCOTTD_COMMONJS_MODULE_OPTIONS,
  murcottdChildOutputFilename
} from './murcottd-entry-build.mjs'
import { createRequire } from 'node:module'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { smokeProfileStateWorkers } from './profile-state-worker-smoke.mjs'
import { smokeForeignSqliteReaderWorker } from './foreign-sqlite-reader-worker-smoke.mjs'
import { smokeSessionScannerService } from './session-scanner-service-smoke.mjs'
import { materializeWatcherPackage } from './murcottd-watcher-package.mjs'
import { stageMurcottdWindowsProcessTree } from './murcottd-windows-process-tree.mjs'
import { stageMurcottdWindowsCliLauncher } from './murcottd-windows-cli-launcher.mjs'
import { stageMurcottdWindowsSecurity } from './murcottd-windows-security.mjs'
import { stageMurcottdWindowsRegistry } from './murcottd-windows-registry.mjs'
import { stageMurcottdMobileWebBundle } from './murcottd-mobile-web-bundle.mjs'
import {
  MURCOTTD_EMOJI_SHORTCODE_DATASET,
  MURCOTTD_CLI_ENTRY_FILENAME,
  MURCOTTD_CLI_PACKAGE_FILENAME,
  MURCOTTD_COMPUTER_USE_RUNTIME_ARTIFACTS,
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME,
  MURCOTTD_NODE_PTY_DIR,
  MURCOTTD_NODE_PTY_JS_ARTIFACTS,
  MURCOTTD_NODE_RUNTIME_MARKER_FILENAME,
  MURCOTTD_PARCEL_WATCHER_ENTRY,
  MURCOTTD_PARCEL_WATCHER_NATIVE,
  MURCOTTD_PROVIDER_EXEC_FILENAME,
  MURCOTTD_PROVIDER_EXEC_SLOT_FILE,
  MURCOTTD_TERMINAL_HOST_FILENAME,
  MURCOTTD_TERMINAL_HOST_SLOT_FILE,
  MURCOTTD_SERVER_TARGET_FILENAME,
  MURCOTTD_VERSION_FILENAME,
  murcottdNodePtySlotFiles,
  murcottdRipgrepArtifact
} from '../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-artifacts.ts'
import { computeMurcottdFullVersion } from './murcottd-artifact-version.mjs'
import {
  NODE_RUNTIME_ASSETS,
  NODE_RUNTIME_PIN
} from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import {
  findSlotProblems,
  readManifest,
  slotNeedsTerminalHost
} from '../prebuilds/murcottd-prebuild-slot-contents.mjs'
import {
  agentBrowserDependencyBinaryPath,
  murcottdAgentBrowserNativeName
} from '../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-agent-browser-name.ts'
import { runProcessSync } from '@murcott/process-host'
import { describeProcessFailure } from '../../tool-invocation/process-failure-message.mjs'
import { buildMurcottdNodeJavaScript } from './murcottd-node-javascript.mjs'

const { darkBuildMarkers } = createRequire(import.meta.url)('../../../dark-build-switches.cjs')

const ROOT = join(import.meta.dirname, '../../..', '..')
const OUT_DIR = process.env.MURCOTTD_OUT_DIR
  ? resolve(process.env.MURCOTTD_OUT_DIR)
  : join(ROOT, 'out', 'murcottd')
// Ship fork/worker entries beside murcottd.js: remote deployments have no desktop out/main fallback, and a missing daemon loses terminals on restart.
const childOutFile = (role) =>
  join(OUT_DIR, murcottdChildOutputFilename(MURCOTTD_CHILD_ENTRY_POINTS[role]))
const WATCHER_OUT_FILE = childOutFile('watcher')
const DAEMON_OUT_FILE = childOutFile('daemon')
const SERVER_OUT_FILE = join(OUT_DIR, MURCOTTD_SERVER_ENTRY_FILENAME)
const BUILD_TARGET = process.env.MURCOTTD_BUILD_TARGET
if (!BUILD_TARGET) {
  throw new Error('MURCOTTD_BUILD_TARGET is required; run `pnpm build:murcottd`')
}
const [targetPlatform, targetArch] = BUILD_TARGET.split('-')
const targetIsWindows = targetPlatform === 'win32'
const runtimeAsset = NODE_RUNTIME_ASSETS[BUILD_TARGET]
if (!runtimeAsset) {
  throw new Error(`Unsupported MURCOTTD_BUILD_TARGET: ${BUILD_TARGET}`)
}
// Set only when the build host can run this target's runtime.
const nodeRuntimePath = process.env.MURCOTTD_NODE_RUNTIME_PATH || null
const PREBUILDS_DIR = process.env.MURCOTTD_PREBUILDS_DIR
if (!PREBUILDS_DIR) {
  throw new Error('MURCOTTD_PREBUILDS_DIR is required; run `pnpm build:murcottd`')
}
const AGENT_BROWSER_LIBC = BUILD_TARGET.endsWith('-musl') ? 'musl' : 'glibc'
const AGENT_BROWSER_NAME = murcottdAgentBrowserNativeName(
  targetPlatform,
  targetArch,
  AGENT_BROWSER_LIBC
)
const AGENT_BROWSER_SOURCE = join(
  ROOT,
  ...agentBrowserDependencyBinaryPath(targetPlatform, targetArch, AGENT_BROWSER_LIBC)
)
const AGENT_BROWSER_OUTPUT = join(OUT_DIR, AGENT_BROWSER_NAME)
const WATCHER_MODULE_DIR = join(OUT_DIR, 'node_modules', '@parcel', 'watcher')

async function stageParcelWatcher(target) {
  const requireFromWatcher = createRequire(
    join(ROOT, 'node_modules', '@parcel', 'watcher', 'index.js')
  )
  const nativeSource = await materializeWatcherPackage(target)
  const wrapperSource = requireFromWatcher.resolve('@parcel/watcher/wrapper.js')
  mkdirSync(WATCHER_MODULE_DIR, { recursive: true })
  await build({
    ...MURCOTTD_COMMONJS_MODULE_OPTIONS,
    stdin: {
      contents:
        `const {createWrapper}=require(${JSON.stringify(wrapperSource)});` +
        `module.exports=createWrapper(require('./watcher.node'));`,
      resolveDir: ROOT,
      sourcefile: 'murcottd-parcel-watcher-entry.js'
    },
    bundle: true,
    platform: 'node',
    target: MURCOTTD_SERVER_BUILD_TARGET,
    format: 'cjs',
    outfile: join(OUT_DIR, MURCOTTD_PARCEL_WATCHER_ENTRY),
    external: ['./watcher.node'],
    minify: true,
    sourcemap: false,
    logLevel: 'error'
  })
  copyFileSync(nativeSource, join(OUT_DIR, MURCOTTD_PARCEL_WATCHER_NATIVE))
}

/** node-pty's JS plus only this target's prebuild slot: its addons where node-pty's loader looks,
 * and on POSIX the provider exec helper. */
function stagePrebuildSlot(target) {
  const problems = findSlotProblems(readManifest(PREBUILDS_DIR), PREBUILDS_DIR, [target])
  if (problems.length > 0) {
    throw new Error(`[build-murcottd] node-pty prebuild for ${target}: ${problems.join('; ')}`)
  }
  const slotFiles = Object.keys(readManifest(PREBUILDS_DIR).slots[target].files).sort()
  const expected = murcottdNodePtySlotFiles(target).sort()
  const providerExec = targetIsWindows ? [] : [MURCOTTD_PROVIDER_EXEC_SLOT_FILE]
  const terminalHost = slotNeedsTerminalHost(target) ? [MURCOTTD_TERMINAL_HOST_SLOT_FILE] : []
  const expectedAll = [...expected, ...providerExec, ...terminalHost].sort()
  if (slotFiles.join('\0') !== expectedAll.join('\0')) {
    throw new Error(
      `[build-murcottd] ${target} prebuild ships ${slotFiles.join(', ')}; murcottd-artifacts.ts expects ${expectedAll.join(', ')}`
    )
  }
  const sourceDir = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))
  for (const artifact of MURCOTTD_NODE_PTY_JS_ARTIFACTS) {
    const destination = join(OUT_DIR, artifact)
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(sourceDir, artifact.slice(MURCOTTD_NODE_PTY_DIR.length + 1)), destination)
  }
  for (const file of expected) {
    const destination = join(OUT_DIR, MURCOTTD_NODE_PTY_DIR, 'build', 'Release', ...file.split('/'))
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(PREBUILDS_DIR, target, ...file.split('/')), destination)
    if (file === 'spawn-helper') {
      chmodSync(destination, 0o755)
    }
  }
  // Beside the server entry: the server execs every POSIX provider CLI through it.
  for (const file of providerExec) {
    const destination = join(OUT_DIR, ...MURCOTTD_PROVIDER_EXEC_FILENAME.split('/'))
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(PREBUILDS_DIR, target, ...file.split('/')), destination)
    chmodSync(destination, 0o755)
  }
  for (const file of terminalHost) {
    const destination = join(OUT_DIR, ...MURCOTTD_TERMINAL_HOST_FILENAME.split('/'))
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(PREBUILDS_DIR, target, ...file.split('/')), destination)
    chmodSync(destination, 0o755)
  }
}

rmSync(OUT_DIR, { recursive: true, force: true })
mkdirSync(OUT_DIR, { recursive: true })
writeFileSync(join(OUT_DIR, MURCOTTD_SERVER_TARGET_FILENAME), `${BUILD_TARGET}\n`)
// Outside the artifact list, so the version hash and every deploy ignore it.
for (const marker of darkBuildMarkers()) {
  writeFileSync(join(OUT_DIR, marker.fileName), marker.text)
}
writeFileSync(
  join(OUT_DIR, MURCOTTD_NODE_RUNTIME_MARKER_FILENAME),
  `${runtimeAsset.executableSha256}\n`
)
stagePrebuildSlot(BUILD_TARGET)
await stageParcelWatcher(BUILD_TARGET)
stageMurcottdWindowsProcessTree(ROOT, OUT_DIR, BUILD_TARGET)
stageMurcottdWindowsCliLauncher(ROOT, OUT_DIR, BUILD_TARGET)
stageMurcottdWindowsSecurity(ROOT, OUT_DIR, BUILD_TARGET, undefined, undefined, {
  enabled: process.env.MURCOTT_REUSE_PREPARED_WINDOWS_SECURITY === 'true',
  runtimePath: nodeRuntimePath
})
stageMurcottdWindowsRegistry(ROOT, OUT_DIR, BUILD_TARGET)
const emojiDatasetOutput = join(OUT_DIR, MURCOTTD_EMOJI_SHORTCODE_DATASET)
mkdirSync(dirname(emojiDatasetOutput), { recursive: true })
copyFileSync(join(ROOT, 'src/shared/text/emojibase-en-shortcodes.json'), emojiDatasetOutput)
// The desktop template omits it: ~10 MB per target, and murcottd already treats it as optional.
if (existsSync(AGENT_BROWSER_SOURCE) && process.env.MURCOTTD_OMIT_AGENT_BROWSER !== '1') {
  copyFileSync(AGENT_BROWSER_SOURCE, AGENT_BROWSER_OUTPUT)
  if (!targetIsWindows) {
    chmodSync(AGENT_BROWSER_OUTPUT, 0o755)
  }
}
{
  const [, ripgrepPlatform, ripgrepName] = murcottdRipgrepArtifact(BUILD_TARGET).split('/')
  const outputDir = join(OUT_DIR, 'ripgrep', ripgrepPlatform)
  mkdirSync(outputDir, { recursive: true })
  const outputPath = join(outputDir, ripgrepName)
  copyFileSync(
    join(ROOT, 'node_modules', '@vscode', 'ripgrep-universal', 'bin', ripgrepPlatform, ripgrepName),
    outputPath
  )
  if (!targetIsWindows) {
    chmodSync(outputPath, 0o755)
  }
}
cpSync(join(ROOT, 'resources', 'licenses', 'ripgrep'), join(OUT_DIR, 'ripgrep', 'licenses'), {
  recursive: true
})
cpSync(join(ROOT, 'resources', 'native-chat-visuals'), join(OUT_DIR, 'native-chat-visuals'), {
  recursive: true
})
for (const artifact of MURCOTTD_COMPUTER_USE_RUNTIME_ARTIFACTS) {
  mkdirSync(dirname(join(OUT_DIR, artifact)), { recursive: true })
  copyFileSync(join(ROOT, 'native', ...artifact.split('/')), join(OUT_DIR, ...artifact.split('/')))
}
stageMurcottdMobileWebBundle(OUT_DIR)

const sharedJavaScript = process.env.MURCOTTD_TEMPLATE_JAVASCRIPT
if (sharedJavaScript) {
  for (const file of [
    MURCOTTD_SERVER_ENTRY_FILENAME,
    MURCOTTD_LAUNCHER_FILENAME,
    MURCOTTD_CLI_ENTRY_FILENAME,
    MURCOTTD_CLI_PACKAGE_FILENAME,
    ...Object.values(MURCOTTD_CHILD_ENTRY_POINTS).map(murcottdChildOutputFilename)
  ]) {
    const destination = join(OUT_DIR, file)
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(sharedJavaScript, file), destination)
  }
} else {
  await buildMurcottdNodeJavaScript(OUT_DIR)
}

async function checkNodeEntries() {
  // Smoke plain-Node resolution beyond Electron-name scans: dynamic requires/natives/top-level throws can still fail.
  // Assert exit code: minified crash reports echo the whole bundle line, falsely matching any expected message.
  const smoke = spawnSync(process.execPath, [SERVER_OUT_FILE, '--murcottd-smoke-load-check'], {
    encoding: 'utf8',
    timeout: 60_000
  })
  const smokeOutput = `${smoke.stdout ?? ''}${smoke.stderr ?? ''}`
  if (smoke.error || smoke.signal || smoke.status !== 0) {
    console.error(
      `[build-murcottd] the bundle lost Node load compatibility.\n` +
        `Expected a clean load-check exit, got status=${smoke.status ?? 'none'} ` +
        `signal=${smoke.signal ?? 'none'} ` +
        `error=${smoke.error?.message ?? 'none'}\n${smokeOutput.slice(0, 2000)}`
    )
    process.exitCode = 1
  }
  const providerSmoke = runProcessSync({
    program: process.execPath,
    args: [SERVER_OUT_FILE, '--murcottd-structured-provider-load-check'],
    timeoutMs: 60_000
  })
  if (providerSmoke.code !== 0 || providerSmoke.timedOut || providerSmoke.outputTruncated) {
    console.error(
      `[build-murcottd] the packaged structured provider failed to load.\n${describeProcessFailure(providerSmoke)}`
    )
    process.exitCode = 1
  }
  // Load the shipped entry and check arguments through their defining owner; PTY lifecycle belongs to smoke:murcottd-terminal.
  // Assert exit code because minified exception text includes unrelated bundle strings.
  const daemonSmoke = spawnSync(
    process.execPath,
    [
      '-e',
      `require(${JSON.stringify(DAEMON_OUT_FILE)})\n` +
        `const { parseArgs } = require(${JSON.stringify(join(ROOT, 'src/main/daemon/launch/daemon-command-arguments.ts'))})\n` +
        `if (typeof parseArgs !== 'function') { process.exit(3) }\n` +
        `try { parseArgs([]); process.exit(4) } catch { process.exit(0) }`
    ],
    {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, MURCOTT_DAEMON_ENTRY_LOAD_CHECK: '1' }
    }
  )
  const daemonSmokeOutput = `${daemonSmoke.stdout ?? ''}${daemonSmoke.stderr ?? ''}`
  if (daemonSmoke.error || daemonSmoke.signal || daemonSmoke.status !== 0) {
    console.error(
      `[build-murcottd] the daemon child lost Node load compatibility.\n` +
        `Expected a clean load check, got status=${daemonSmoke.status ?? 'none'} ` +
        `signal=${daemonSmoke.signal ?? 'none'} ` +
        `error=${daemonSmoke.error?.message ?? 'none'}\n${daemonSmokeOutput.slice(0, 2000)}`
    )
    process.exitCode = 1
  }
  const watcherFailure = nodeRuntimePath ? await smokeLoadWatcherChild(nodeRuntimePath) : null
  if (watcherFailure) {
    console.error(
      `[build-murcottd] the watcher child failed under the bundled runtime.\n${watcherFailure}`
    )
    process.exitCode = 1
  }
}

await checkNodeEntries()

/** @type {{ label: string, smoke: (outDir: string, options?: { runtimePath?: string }) => unknown }[]} */
const workerSmokes = [
  { label: 'profile state worker', smoke: smokeProfileStateWorkers },
  { label: 'foreign SQLite reader worker', smoke: smokeForeignSqliteReaderWorker },
  { label: 'session scanner service', smoke: smokeSessionScannerService }
]
// Each shipped child is checked under the build's Node and, when set, the pinned runtime.
for (const { label, smoke } of workerSmokes) {
  try {
    await smoke(OUT_DIR)
    if (nodeRuntimePath) {
      await smoke(OUT_DIR, { runtimePath: nodeRuntimePath })
    }
  } catch (error) {
    console.error(`[build-murcottd] ${label} check failed:`, error)
    process.exitCode = 1
  }
}

// Remote install directories key by content hash; version alone would reuse install-complete directories with stale bytes.
if (process.exitCode !== 1) {
  const fullVersion = computeMurcottdFullVersion(OUT_DIR, {
    target: BUILD_TARGET,
    agentBrowserFilename: AGENT_BROWSER_NAME
  })
  writeFileSync(join(OUT_DIR, MURCOTTD_VERSION_FILENAME), fullVersion)
  console.log(`[build-murcottd] ok — ${fullVersion}, Node ${NODE_RUNTIME_PIN.version} referenced.`)
}

// Verify the shipped native watcher actually subscribes under the bundled runtime.
async function smokeLoadWatcherChild(runtimePath) {
  const probeDir = mkdtempSync(join(tmpdir(), 'murcottd-watcher-smoke-'))
  const child = fork(WATCHER_OUT_FILE, [], {
    execPath: runtimePath,
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    windowsHide: true
  })
  let stderr = ''
  let subscribed = false
  child.stderr?.on('data', (chunk) => {
    stderr += String(chunk)
  })
  try {
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL')
        resolve(`Watcher did not complete its subscription within 30s.\n${stderr.slice(0, 2000)}`)
      }, 30_000)
      const settle = (failure) => {
        clearTimeout(timer)
        resolve(failure)
      }
      child.on('message', (message) => {
        subscribed ||= message?.op === 'subscribed'
        if (message?.op === 'subscribed' || message?.op === 'subscribe-failed') {
          child.disconnect()
        }
      })
      child.on('error', (error) => settle(`fork failed: ${error.message}`))
      // Disconnect exits 0; nonzero/signal before that is a load failure.
      child.on('exit', (code, signal) =>
        settle(
          code === 0 && subscribed
            ? null
            : `subscribed=${subscribed} exit code=${code} signal=${signal}\n${stderr.slice(0, 2000)}`
        )
      )
      child.send({ op: 'subscribe', id: 1, dir: probeDir, opts: {} })
    })
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
}
