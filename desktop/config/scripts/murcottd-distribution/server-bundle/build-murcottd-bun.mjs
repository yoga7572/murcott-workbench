#!/usr/bin/env node
// Compile a standalone Bun `murcottd` binary backed by Rust `murcott-terminal-host` and `murcott-sidecar`
// so remote hosts need zero Node.js runtime or N-API (`node-pty` / `@parcel/watcher`) compatibility.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { build } from 'esbuild'
import {
  buildMurcottdCli,
  MURCOTTD_BUNDLE_PLUGINS,
  MURCOTTD_CHILD_ENTRY_POINTS,
  MURCOTTD_COMMONJS_MODULE_OPTIONS,
  MURCOTTD_EXTERNAL_MODULES,
  MURCOTTD_SERVER_BUILD_TARGET,
  murcottdChildOutputFilename
} from './murcottd-entry-build.mjs'
import {
  MURCOTTD_CLI_ENTRY_FILENAME,
  MURCOTTD_CLI_PACKAGE_FILENAME,
  MURCOTTD_COMPUTER_USE_RUNTIME_ARTIFACTS,
  MURCOTTD_EMOJI_SHORTCODE_DATASET,
  MURCOTTD_SERVER_TARGET_FILENAME,
  MURCOTTD_VERSION_FILENAME,
  MURCOTTD_WINDOWS_CLI_LAUNCHER_FILENAME,
  murcottdRipgrepArtifact
} from '../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-artifacts.ts'
import {
  agentBrowserDependencyBinaryPath,
  murcottdAgentBrowserNativeName
} from '../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-agent-browser-name.ts'
import { computeMurcottdFullVersion } from './murcottd-artifact-version.mjs'
import { assertSafeMurcottdBunOutDir } from './murcottd-bun-out-dir-guard.mjs'
import { stageMurcottdMobileWebBundle } from './murcottd-mobile-web-bundle.mjs'
import { stageMurcottdWindowsCliLauncher } from './murcottd-windows-cli-launcher.mjs'
import { stageMurcottdWindowsProcessTree } from './murcottd-windows-process-tree.mjs'
import { stageMurcottdWindowsSecurity } from './murcottd-windows-security.mjs'
import { stageMurcottdWindowsRegistry } from './murcottd-windows-registry.mjs'
import { resolveBuildSourceCommit } from '../../build-identity/build-source-commit.mjs'
import { verifyNativeBinaryFormat } from '../../native-build/native-binary-format.mjs'
import { windowsConptyRuntimeDir } from '../prebuilds/murcottd-prebuild-slot-contents.mjs'
import {
  recordMurcottdAotOrderProfile,
  resolveMurcottdAotOrderConfig
} from './murcottd-aot-order.mjs'

const ROOT = join(import.meta.dirname, '../../..', '..')
const argv = process.argv.slice(2)

function argValue(flag) {
  const index = argv.indexOf(flag)
  return index !== -1 && index + 1 < argv.length ? argv[index + 1] : null
}

const SERVER_TARGET_TO_BUN_TARGET = {
  'darwin-arm64': 'bun-darwin-arm64',
  'darwin-x64': 'bun-darwin-x64-baseline',
  'linux-arm64-glibc': 'bun-linux-arm64',
  'linux-x64-glibc': 'bun-linux-x64-baseline',
  'linux-arm64-musl': 'bun-linux-arm64-musl',
  'linux-x64-musl': 'bun-linux-x64-musl-baseline',
  'win32-arm64': 'bun-windows-arm64',
  'win32-x64': 'bun-windows-x64-baseline'
}

const rawTarget = argValue('--target') ?? process.env.MURCOTTD_BUN_TARGET ?? null
const bunTarget = rawTarget ? (SERVER_TARGET_TO_BUN_TARGET[rawTarget] ?? rawTarget) : null
const bunExecutable = process.env.MURCOTTD_BUN_EXECUTABLE || 'bun'
const explicitDisableAot = argv.includes('--no-aot') || process.env.MURCOTTD_BUN_AOT === '0'
const explicitEnableAot =
  !explicitDisableAot && (argv.includes('--aot') || process.env.MURCOTTD_BUN_AOT === '1')
const enableTrim = argv.includes('--trim') || process.env.MURCOTTD_BUN_TRIM === '1'
const keepFunctionSource = argv.includes('--keep-function-source')
const outDir = resolve(
  argValue('--out-dir') ??
    argValue('--out') ??
    process.env.MURCOTTD_BUN_OUT_DIR ??
    join(ROOT, 'out', 'murcottd-bun')
)
const shouldSmoke = argv.includes('--smoke')
const isWindowsTarget = bunTarget ? bunTarget.includes('windows') : process.platform === 'win32'
const targetPlatform = bunTarget
  ? bunTarget.includes('windows')
    ? 'win32'
    : bunTarget.includes('darwin')
      ? 'darwin'
      : 'linux'
  : process.platform
const targetArch = bunTarget ? (bunTarget.includes('arm64') ? 'arm64' : 'x64') : process.arch
function detectHostLinuxLibc() {
  if (process.platform !== 'linux') {
    return null
  }
  const report = process.report?.getReport?.()
  const header = report && typeof report === 'object' ? report.header : null
  return header && typeof header.glibcVersionRuntime === 'string' && header.glibcVersionRuntime
    ? 'glibc'
    : 'musl'
}

const hostLibc = detectHostLinuxLibc()
const targetLibc =
  targetPlatform === 'linux'
    ? bunTarget
      ? bunTarget.includes('musl')
        ? 'musl'
        : 'glibc'
      : (hostLibc ?? 'glibc')
    : null
const buildTargetKey = `${targetPlatform}-${targetArch}`
const serverTarget = targetPlatform === 'linux' ? `${buildTargetKey}-${targetLibc}` : buildTargetKey
// Always pass explicit `--target` (including `-baseline` for x64) so host x64 builds never require AVX2.
const effectiveBunTarget = bunTarget ?? SERVER_TARGET_TO_BUN_TARGET[serverTarget] ?? null
const isHostTarget =
  targetPlatform === process.platform &&
  targetArch === process.arch &&
  (targetPlatform !== 'linux' || targetLibc === hostLibc)
function detectBunAotSupport(executable) {
  const probe = spawnSync(executable, ['build', '--help'], { encoding: 'utf8', timeout: 10_000 })
  return probe.status === 0 && `${probe.stdout ?? ''}${probe.stderr ?? ''}`.includes('--aot')
}
const bunSupportsAot =
  !explicitDisableAot && isHostTarget ? detectBunAotSupport(bunExecutable) : false
if (explicitEnableAot && !isHostTarget) {
  throw new Error(
    `[build-murcottd-bun] --aot cannot cross-compile to ${serverTarget}; run on a native ${serverTarget} host or pass --no-aot.`
  )
}
if (explicitEnableAot && !bunSupportsAot) {
  throw new Error(
    `[build-murcottd-bun] --aot was requested, but ${bunExecutable} does not support \`bun build --aot\`.`
  )
}
// Default AOT ON for native host builds when the active Bun binary supports `--aot`.
const enableAot = !explicitDisableAot && isHostTarget && bunSupportsAot
const allowAotCodeFromDisk =
  !argv.includes('--no-aot-allow-code-from-disk') &&
  (enableAot ||
    argv.includes('--aot-allow-code-from-disk') ||
    process.env.MURCOTTD_BUN_AOT_ALLOW_CODE_FROM_DISK === '1')
const formatOptions = targetLibc ? { libc: targetLibc } : {}
const exeSuffix = isWindowsTarget ? '.exe' : ''
const murcottdBinPath = join(outDir, `murcottd${exeSuffix}`)

function resolveRustBinary(crateName, binName) {
  const filename = `${binName}${exeSuffix}`
  const explicitDir = process.env.MURCOTTD_RUST_BIN_DIR
  const targetQualified = [
    ...(explicitDir
      ? [join(explicitDir, serverTarget, filename), join(explicitDir, buildTargetKey, filename)]
      : []),
    join(ROOT, 'native', crateName, '.build', serverTarget, filename),
    join(ROOT, 'native', crateName, '.build', buildTargetKey, filename),
    ...(crateName === 'provider-exec'
      ? [
          ...(serverTarget === 'linux-x64-glibc'
            ? [
                join(
                  ROOT,
                  'out',
                  'murcottd-prebuilds',
                  'linux-x64-glibc217',
                  'provider-exec',
                  filename
                )
              ]
            : []),
          join(ROOT, 'out', 'murcottd-prebuilds', serverTarget, 'provider-exec', filename)
        ]
      : []),
    ...(crateName === 'journal-file-lock'
      ? [
          ...(serverTarget === 'linux-x64-glibc'
            ? [join(ROOT, 'out', 'murcottd-prebuilds', 'linux-x64-glibc217', filename)]
            : []),
          join(ROOT, 'out', 'murcottd-prebuilds', serverTarget, filename)
        ]
      : [])
  ]
  const hostFallbacks = isHostTarget
    ? [
        ...(explicitDir ? [join(explicitDir, filename)] : []),
        join(ROOT, 'native', crateName, '.build', targetArch, filename),
        join(ROOT, 'native', crateName, '.build', filename),
        join(ROOT, 'native', crateName, 'target', 'release', filename),
        join(ROOT, 'native', crateName, 'target', 'debug', filename)
      ]
    : []
  return [...targetQualified, ...hostFallbacks].find((candidate) => existsSync(candidate)) ?? null
}

const allowUnsafeOutDir =
  argv.includes('--allow-unsafe-out-dir') || process.env.MURCOTTD_BUN_ALLOW_UNSAFE_OUT_DIR === '1'
// Generous: a first run of a fresh ~100MB binary can sit behind an AV/Gatekeeper scan on CI.
const SMOKE_PROBE_TIMEOUT_MS = 60_000
const SMOKE_SHUTDOWN_TIMEOUT_MS = 15_000
const aotOrderConfig = resolveMurcottdAotOrderConfig({ argv, root: ROOT, bunExecutable, enableAot })
const MURCOTTD_BUN_ENTRY_POINT =
  'config/scripts/murcottd-distribution/server-bundle/murcottd-bun-entry.ts'
const bunExternalModules = [...MURCOTTD_EXTERNAL_MODULES, 'cpu-features']
const rootPackageVersion = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const baseBunArgs = [
  'build',
  join(ROOT, MURCOTTD_BUN_ENTRY_POINT),
  '--compile',
  '--minify',
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-bunfig',
  '--define',
  `__MURCOTT_CLI_VERSION__=${JSON.stringify(rootPackageVersion)}`,
  '--define',
  `__MURCOTT_BUN_AOT__=${enableAot ? 'true' : 'false'}`,
  ...(enableAot
    ? [
        '--aot',
        ...(allowAotCodeFromDisk ? ['--aot-allow-code-from-disk'] : []),
        ...(enableTrim ? ['--trim'] : []),
        ...(!keepFunctionSource ? ['--no-compile-function-source'] : [])
      ]
    : []),
  // Native --aot compiles directly for the host without fetching remote cross-compile targets.
  ...(!enableAot && effectiveBunTarget ? [`--target=${effectiveBunTarget}`] : []),
  ...bunExternalModules.flatMap((mod) => ['--external', mod])
]
if (aotOrderConfig.recordOrder) {
  recordMurcottdAotOrderProfile({
    bunExecutable,
    root: ROOT,
    baseBunArgs,
    orderFilePath: aotOrderConfig.orderFilePath,
    rootPackageVersion
  })
  process.exit(0)
}
assertSafeMurcottdBunOutDir(outDir, {
  root: ROOT,
  tmpDir: tmpdir(),
  runnerTemp: process.env.RUNNER_TEMP ?? '',
  allowUnsafe: allowUnsafeOutDir
})
rmSync(outDir, { recursive: true, force: true })
mkdirSync(join(outDir, 'bin'), { recursive: true })
const bunArgs = [
  ...baseBunArgs,
  ...(aotOrderConfig.useAotOrder ? [`--aot-order=${aotOrderConfig.bunOrderArgPath}`] : []),
  '--outfile',
  murcottdBinPath
]
const compileResult = spawnSync(bunExecutable, bunArgs, { cwd: ROOT, stdio: 'inherit' })
if (compileResult.status !== 0) {
  throw new Error(`bun build --compile failed with exit code ${compileResult.status ?? 'unknown'}`)
}
if (!isWindowsTarget) {
  chmodSync(murcottdBinPath, 0o755)
}
verifyNativeBinaryFormat(murcottdBinPath, targetPlatform, targetArch, formatOptions)
const buildHash = createHash('sha256')
  .update(readFileSync(murcottdBinPath))
  .digest('hex')
  .slice(0, 16)
writeFileSync(join(outDir, '.build-hash'), `${buildHash}\n`)
writeFileSync(join(outDir, '.aot'), enableAot ? '1\n' : '0\n')

// 2. Stage sibling Rust & native helper binaries into `bin/`.
for (const [crateName, binName, required] of [
  ['murcott-terminal-host', 'murcott-terminal-host', true],
  ['murcott-sidecar', 'murcott-sidecar', true],
  ['journal-file-lock', 'journal-file-lock', true],
  ['provider-exec', 'murcott-provider-exec', !isWindowsTarget]
]) {
  let source = resolveRustBinary(crateName, binName)
  if (!source && crateName === 'journal-file-lock' && isHostTarget) {
    const buildLock = spawnSync(
      process.execPath,
      [join(ROOT, 'config/scripts/native-build/build-journal-file-lock.mjs')],
      { cwd: ROOT, stdio: 'inherit' }
    )
    if (buildLock.status === 0) {
      source = resolveRustBinary(crateName, binName)
    }
  }
  if (!source) {
    if (required) {
      throw new Error(
        `[build-murcottd-bun] Required native binary ${binName}${exeSuffix} not found for ${serverTarget}; build native/${crateName} or set MURCOTTD_RUST_BIN_DIR.`
      )
    }
    continue
  }
  const dest = join(outDir, 'bin', `${binName}${exeSuffix}`)
  copyFileSync(source, dest)
  if (!isWindowsTarget) {
    chmodSync(dest, 0o755)
  }
  verifyNativeBinaryFormat(dest, targetPlatform, targetArch, formatOptions)
}

// 3. Build child worker scripts flat beside `murcottd` and the bundled `murcott-shell` CLI entry.
await Promise.all([
  ...Object.values(MURCOTTD_CHILD_ENTRY_POINTS).map((entry) =>
    build({
      ...MURCOTTD_COMMONJS_MODULE_OPTIONS,
      entryPoints: [join(ROOT, entry)],
      bundle: true,
      platform: 'node',
      target: MURCOTTD_SERVER_BUILD_TARGET,
      format: 'cjs',
      outfile: join(outDir, murcottdChildOutputFilename(entry)),
      external: MURCOTTD_EXTERNAL_MODULES,
      plugins: MURCOTTD_BUNDLE_PLUGINS,
      minify: true,
      sourcemap: false,
      define: {
        ...MURCOTTD_COMMONJS_MODULE_OPTIONS.define,
        'process.env.NODE_ENV': '"production"'
      },
      logLevel: 'error'
    })
  ),
  buildMurcottdCli(join(outDir, MURCOTTD_CLI_ENTRY_FILENAME))
])
const { version: cliVersion } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const cliPackagePath = join(outDir, MURCOTTD_CLI_PACKAGE_FILENAME)
mkdirSync(dirname(cliPackagePath), { recursive: true })
writeFileSync(
  cliPackagePath,
  `${JSON.stringify({ type: 'commonjs', private: true, version: cliVersion, commit: resolveBuildSourceCommit() })}\n`
)
writeFileSync(join(outDir, MURCOTTD_SERVER_TARGET_FILENAME), `${serverTarget}\n`)

// 3b. On Windows targets, stage N-API addons, `bin/murcott-shell.exe`, and bundled ConPTY (`bin/conpty/{conpty.dll,OpenConsole.exe}`).
if (isWindowsTarget) {
  stageMurcottdWindowsProcessTree(ROOT, outDir, buildTargetKey)
  stageMurcottdWindowsSecurity(ROOT, outDir, buildTargetKey)
  stageMurcottdWindowsRegistry(ROOT, outDir, buildTargetKey)
  stageMurcottdWindowsCliLauncher(ROOT, outDir, buildTargetKey)
  verifyNativeBinaryFormat(
    join(outDir, ...MURCOTTD_WINDOWS_CLI_LAUNCHER_FILENAME.split('/')),
    'win32',
    targetArch
  )
  const conptySourceDir = windowsConptyRuntimeDir(
    join(ROOT, 'node_modules', 'node-pty'),
    targetArch
  )
  const conptyDestDir = join(outDir, 'bin', 'conpty')
  mkdirSync(conptyDestDir, { recursive: true })
  for (const conptyFile of ['conpty.dll', 'OpenConsole.exe']) {
    const dest = join(conptyDestDir, conptyFile)
    copyFileSync(join(conptySourceDir, conptyFile), dest)
    verifyNativeBinaryFormat(
      dest,
      'win32',
      targetArch,
      conptyFile.endsWith('.dll') ? { peType: 'dll' } : {}
    )
  }
}

// 4. Stage static runtime assets (emoji shortcodes, ripgrep + licenses, computer-use runtimes, mobile-web, native-chat visuals).
const emojiDest = join(outDir, MURCOTTD_EMOJI_SHORTCODE_DATASET)
mkdirSync(dirname(emojiDest), { recursive: true })
copyFileSync(join(ROOT, 'src/shared/text/emojibase-en-shortcodes.json'), emojiDest)
const [, ripgrepPlatform, ripgrepName] = murcottdRipgrepArtifact(buildTargetKey).split('/')
const ripgrepSrc = join(
  ROOT,
  'node_modules',
  '@vscode',
  'ripgrep-universal',
  'bin',
  ripgrepPlatform,
  ripgrepName
)
if (!existsSync(ripgrepSrc)) {
  throw new Error(
    `[build-murcottd-bun] Required ripgrep binary missing for ${serverTarget}: ${ripgrepSrc}`
  )
}
const ripgrepDir = join(outDir, 'ripgrep', ripgrepPlatform)
mkdirSync(ripgrepDir, { recursive: true })
const ripgrepDest = join(ripgrepDir, ripgrepName)
copyFileSync(ripgrepSrc, ripgrepDest)
if (!isWindowsTarget) {
  chmodSync(ripgrepDest, 0o755)
}
verifyNativeBinaryFormat(ripgrepDest, targetPlatform, targetArch, formatOptions)
cpSync(join(ROOT, 'resources', 'licenses', 'ripgrep'), join(outDir, 'ripgrep', 'licenses'), {
  recursive: true
})
cpSync(join(ROOT, 'resources', 'native-chat-visuals'), join(outDir, 'native-chat-visuals'), {
  recursive: true
})
for (const artifact of MURCOTTD_COMPUTER_USE_RUNTIME_ARTIFACTS) {
  mkdirSync(dirname(join(outDir, artifact)), { recursive: true })
  copyFileSync(join(ROOT, 'native', ...artifact.split('/')), join(outDir, ...artifact.split('/')))
}
let stagedAgentBrowserFilename = null
if (process.env.MURCOTTD_OMIT_AGENT_BROWSER === '0') {
  const browserLibc = targetLibc ?? 'glibc'
  const browserName = murcottdAgentBrowserNativeName(targetPlatform, targetArch, browserLibc)
  const browserSrc = join(
    ROOT,
    'node_modules',
    ...agentBrowserDependencyBinaryPath(targetPlatform, targetArch, browserLibc)
  )
  if (existsSync(browserSrc)) {
    const browserDest = join(outDir, browserName)
    copyFileSync(browserSrc, browserDest)
    if (!isWindowsTarget) {
      chmodSync(browserDest, 0o755)
    }
    verifyNativeBinaryFormat(browserDest, targetPlatform, targetArch, formatOptions)
    stagedAgentBrowserFilename = browserName
  }
}
if (existsSync(join(ROOT, 'out', 'mobile-web', 'manifest.json'))) {
  stageMurcottdMobileWebBundle(outDir)
}

// Compute `.version` after all staged assets are in place (covers CLI, workers, addons, and assets
// even when `out/mobile-web/manifest.json` is absent).
const fullVersion = computeMurcottdFullVersion(outDir, {
  target: serverTarget,
  agentBrowserFilename: stagedAgentBrowserFilename,
  standalone: true
})
writeFileSync(join(outDir, MURCOTTD_VERSION_FILENAME), `${fullVersion}\n`)

console.log(
  `[build-murcottd-bun] Built Bun standalone murcottd in ${outDir} (target=${effectiveBunTarget ?? buildTargetKey}, aot=${enableAot ? 'on' : 'off'}, aotOrder=${aotOrderConfig.useAotOrder ? 'on' : 'off'}, trim=${enableTrim ? 'on' : 'off'}, buildHash=${buildHash})`
)

// 5. Optional end-to-end smoke test (boots the compiled binary from an empty temp cwd).
if (shouldSmoke) {
  if (!isHostTarget) {
    console.log(`[build-murcottd-bun] Skipping --smoke for non-host target ${serverTarget}.`)
    process.exit(0)
  }
  const isolatedCwd = mkdtempSync(join(tmpdir(), 'murcottd-bun-smoke-'))
  try {
    const expectedBuildHash = buildHash
    const hashFile = readFileSync(join(outDir, '.build-hash'), 'utf8').trim()
    if (hashFile !== expectedBuildHash) {
      throw new Error(`.build-hash mismatch: got ${hashFile}, expected ${expectedBuildHash}`)
    }
    const versionCheck = spawnSync(murcottdBinPath, ['--version'], {
      cwd: isolatedCwd,
      encoding: 'utf8',
      timeout: SMOKE_PROBE_TIMEOUT_MS
    })
    if (
      versionCheck.error ||
      versionCheck.status !== 0 ||
      versionCheck.stdout.trim() !== fullVersion
    ) {
      throw new Error(
        `Version check failed (expected ${fullVersion}): status=${versionCheck.status} signal=${versionCheck.signal} error=${versionCheck.error?.message ?? 'none'} stdout=${versionCheck.stdout} stderr=${versionCheck.stderr}`
      )
    }
    const cliVersionCheck = spawnSync(
      murcottdBinPath,
      ['--murcott-internal-child', 'cli', '--version'],
      {
        cwd: isolatedCwd,
        encoding: 'utf8',
        timeout: SMOKE_PROBE_TIMEOUT_MS
      }
    )
    if (
      cliVersionCheck.error ||
      cliVersionCheck.status !== 0 ||
      cliVersionCheck.stdout.trim() !== rootPackageVersion
    ) {
      throw new Error(
        `Internal CLI version check failed (expected ${rootPackageVersion}): status=${cliVersionCheck.status} signal=${cliVersionCheck.signal} error=${cliVersionCheck.error?.message ?? 'none'} stdout=${cliVersionCheck.stdout} stderr=${cliVersionCheck.stderr}`
      )
    }
    const ownerAdmissionCheck = spawnSync(
      murcottdBinPath,
      ['--murcott-internal-child', 'owner-admission', '[]'],
      {
        cwd: isolatedCwd,
        encoding: 'utf8',
        timeout: SMOKE_PROBE_TIMEOUT_MS
      }
    )
    if (
      ownerAdmissionCheck.error ||
      ownerAdmissionCheck.status !== 0 ||
      ownerAdmissionCheck.stdout.trim() !== 'CLEAR'
    ) {
      throw new Error(
        `Internal owner-admission check failed: status=${ownerAdmissionCheck.status} stdout=${ownerAdmissionCheck.stdout} stderr=${ownerAdmissionCheck.stderr}`
      )
    }
    const preflight = spawnSync(murcottdBinPath, ['--murcottd-native-preflight'], {
      cwd: isolatedCwd,
      encoding: 'utf8',
      timeout: SMOKE_PROBE_TIMEOUT_MS
    })
    if (preflight.error || preflight.status !== 0 || !preflight.stdout.includes('"status":"ok"')) {
      throw new Error(
        `Native preflight failed (status=${preflight.status} signal=${preflight.signal} error=${preflight.error?.message ?? 'none'}): ${preflight.stdout} ${preflight.stderr}`
      )
    }
    const loadCheck = spawnSync(murcottdBinPath, ['--murcottd-smoke-load-check'], {
      cwd: isolatedCwd,
      encoding: 'utf8',
      timeout: SMOKE_PROBE_TIMEOUT_MS
    })
    if (loadCheck.error || loadCheck.status !== 0) {
      throw new Error(
        `Smoke load check failed (status=${loadCheck.status} signal=${loadCheck.signal} error=${loadCheck.error?.message ?? 'none'}): ${loadCheck.stdout} ${loadCheck.stderr}`
      )
    }
    const userDataDir = join(isolatedCwd, 'user-data')
    mkdirSync(userDataDir, { recursive: true })
    await new Promise((resolveSmoke, rejectSmoke) => {
      const child = spawn(murcottdBinPath, ['--port', '0', '--json', '--no-pairing'], {
        cwd: isolatedCwd,
        env: { ...process.env, MURCOTT_USER_DATA: userDataDir },
        stdio: ['ignore', 'pipe', 'pipe']
      })
      let stdout = ''
      let stderr = ''
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          child.kill('SIGKILL')
          rejectSmoke(
            new Error(`murcottd serve readiness timed out.\nstdout: ${stdout}\nstderr: ${stderr}`)
          )
        }
      }, 15_000)
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString('utf8')
        if (!settled && stdout.includes('"murcott_server_ready"')) {
          settled = true
          clearTimeout(timer)
          const readyLine = stdout
            .split('\n')
            .find((line) => line.includes('"murcott_server_ready"'))
          const ready = readyLine ? JSON.parse(readyLine) : null
          if (ready?.health?.terminalDaemon?.state !== 'live') {
            child.kill('SIGKILL')
            rejectSmoke(new Error(`Expected live terminalDaemon in readiness JSON: ${readyLine}`))
            return
          }
          if (ready?.health?.buildHash !== expectedBuildHash) {
            child.kill('SIGKILL')
            rejectSmoke(
              new Error(
                `Readiness buildHash mismatch: got ${String(ready?.health?.buildHash)}, expected ${expectedBuildHash}`
              )
            )
            return
          }
          if (stderr.includes('entry not found') || stderr.includes('journal-database-open')) {
            child.kill('SIGKILL')
            rejectSmoke(new Error(`Unexpected startup error during Bun murcottd boot:\n${stderr}`))
            return
          }
          child.kill('SIGTERM')
          const shutdownTimer = setTimeout(() => {
            child.kill('SIGKILL')
            rejectSmoke(
              new Error(
                `murcottd serve did not exit within ${SMOKE_SHUTDOWN_TIMEOUT_MS}ms after SIGTERM.\nstdout: ${stdout}\nstderr: ${stderr}`
              )
            )
          }, SMOKE_SHUTDOWN_TIMEOUT_MS)
          child.once('exit', () => {
            clearTimeout(shutdownTimer)
            resolveSmoke()
          })
        }
      })
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString('utf8')
      })
      child.once('exit', (code) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          rejectSmoke(
            new Error(
              `murcottd serve exited early (code=${code}).\nstdout: ${stdout}\nstderr: ${stderr}`
            )
          )
        }
      })
    })
    console.log(
      '[build-murcottd-bun] Smoke test PASSED (preflight + load-check + live `murcottd serve`).'
    )
  } finally {
    rmSync(isolatedCwd, { recursive: true, force: true })
  }
}
