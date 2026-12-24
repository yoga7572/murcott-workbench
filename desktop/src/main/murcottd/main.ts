import {
  claimHostMallocTunables,
  dropInheritedMurcottIdentityEnv,
  withHostProcessBootstrap
} from '../ipc/pty/host-env/host-process-bootstrap'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import process from 'node:process'
import {
  MURCOTTD_VERSION,
  MURCOTTD_VERSION_FILENAME
} from '../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { installSiblingDir } from '../../shared/runtime/install-sibling-require'
import { main } from './serve-startup/murcottd-command-startup'
import { resolveMurcottdExitCode } from './serve-startup/murcottd-exit-code'
import { reserveServeStdoutForReadiness } from '../server/serve-stdout-boundary'
import {
  evaluateMurcottdNativePreflightReport,
  runMurcottdNativePreflightVerdict
} from './native-runtime/murcottd-native-preflight'
import {
  MURCOTTD_PROFILE_PREFLIGHT_FLAG,
  MURCOTTD_STARTUP_PREFLIGHT_FLAG
} from '../../shared/remote-runtime/murcottd-distribution/murcottd-profile-preflight'
import { onNodePtyLoadFailure } from '../providers/pty/node-pty-load-failure'
import {
  confirmBundledMurcottdStartupQualified,
  discardBundledMurcottdStartupQualification,
  forgetBundledMurcottdStartupQualification,
  preflightBundledMurcottdStartup,
  runMurcottdProfilePreflight
} from './runtime-launch/murcottd-profile-preflight'
import { assertMurcottdServerRuntime } from './runtime-launch/murcottd-bundled-runtime'
import {
  formatMurcottdNativePreflightReport,
  MURCOTTD_NATIVE_PREFLIGHT_FLAG
} from '../../shared/remote-runtime/murcottd-distribution/murcottd-native-preflight-report'
import {
  MURCOTTD_CANCEL_MANAGED_STOP_FLAG,
  MURCOTTD_COMPLETE_MANAGED_STOP_FLAG
} from '../../shared/remote-runtime/murcottd-lifecycle/murcottd-stop-request'
import {
  MURCOTTD_WINDOWS_BREAKAWAY_CONTRACT,
  WINDOWS_BREAKAWAY_LAUNCH_FLAG
} from '../../shared/remote-runtime/murcottd-lifecycle/windows-breakaway-launch'
import { runWindowsBreakawayLaunchIfRequested } from './runtime-launch/windows-breakaway-launcher'
import { parseArgs } from './serve-startup/murcottd-command-arguments'
import { MURCOTTD_RECLAIM_STALE_LOCK_FLAG } from '../../shared/remote-runtime/murcottd-lifecycle/murcottd-stale-lock-reclaim'
import { installFatalSignalListenerGuard } from '../crash-reporting/fatal-signal-listener-guard'
import { probeRustPtyHostReadiness } from '../pty/rust-pty-host/rust-pty-binary-path'
import { MURCOTTD_STARTUP_FAILURE_PREFIX } from '../../shared/remote-runtime/murcottd-lifecycle/murcottd-startup-failure'

function bootstrapMurcottdHostProcess(): void {
  // Claim malloc tunables and clear inherited pane/agent identity before any mode can spawn.
  withHostProcessBootstrap('murcottd-main', (host) => {
    claimHostMallocTunables(host)
    dropInheritedMurcottIdentityEnv(host)
  })
}

// A fatal V8 trap must crash, never spin on a JS fault-signal listener.
installFatalSignalListenerGuard()
bootstrapMurcottdHostProcess()

function failStartup(error: unknown): void {
  console.error(MURCOTTD_STARTUP_FAILURE_PREFIX, error)
  // Distinguish configuration refusals so supervisors cannot restart-spin on them.
  process.exit(resolveMurcottdExitCode(error))
}

// A resolved plain-Node module graph proves the build guard; skip probes, ports and data-root locks.
if (process.argv.includes('--murcottd-smoke-load-check')) {
  // Activation loads lazily at startup; load it here so the guard still covers its graph.
  void import('../backend/core-runtime-activation').then(() => process.exit(0), failStartup)
} else if (process.argv[2] === '--murcottd-structured-provider-load-check') {
  // One-shot launch and stop commands must skip server startup and preflights.
  void import('./native-runtime/murcottd-structured-provider-smoke')
    .then(({ smokeLoadMurcottdStructuredProviders }) => smokeLoadMurcottdStructuredProviders())
    .then(() => process.exit(0))
    .catch(failStartup)
} else if (process.argv[2] === WINDOWS_BREAKAWAY_LAUNCH_FLAG) {
  runWindowsBreakawayLaunchIfRequested(MURCOTTD_WINDOWS_BREAKAWAY_CONTRACT, process.argv)
} else if (
  process.argv[2] === MURCOTTD_COMPLETE_MANAGED_STOP_FLAG ||
  process.argv[2] === MURCOTTD_CANCEL_MANAGED_STOP_FLAG
) {
  void import('./host-lifecycle/managed-stop/murcottd-managed-stop-command').then(
    ({ runMurcottdManagedStopCommandAndExit }) =>
      runMurcottdManagedStopCommandAndExit(process.argv.slice(2))
  )
} else if (process.argv[2] === MURCOTTD_RECLAIM_STALE_LOCK_FLAG) {
  void import('./instance-lock/murcottd-stale-lock-reclaim').then(
    ({ runMurcottdStaleLockReclaimCommandAndExit }) =>
      runMurcottdStaleLockReclaimCommandAndExit(process.argv.slice(2))
  )
} else {
  startMurcottdProcess()
}

async function readMurcottdCliVersion(): Promise<string> {
  try {
    const raw = (
      await readFile(
        join(installSiblingDir(dirname(__filename)), MURCOTTD_VERSION_FILENAME),
        'utf8'
      )
    ).trim()
    if (raw) {
      return raw
    }
  } catch {
    // Fall back to the compiled version constant when `.version` is absent (dev runs).
  }
  return MURCOTTD_VERSION
}

function startMurcottdProcess(): void {
  try {
    const argv = process.argv.slice(2)
    if ((argv.includes('--version') || argv.includes('-v')) && parseArgs(argv).version) {
      void readMurcottdCliVersion().then((version) => {
        process.stdout.write(`${version}\n`)
        process.exit(0)
      }, failStartup)
      return
    }
    if ((argv.includes('--help') || argv.includes('-h')) && parseArgs(argv).help) {
      void main(argv).catch(failStartup)
      return
    }
    assertMurcottdServerRuntime()
    const flag = process.argv[2]
    if (flag === MURCOTTD_NATIVE_PREFLIGHT_FLAG && process.argv.length === 3) {
      void evaluateMurcottdNativePreflightReport()
        .then(({ status, reason }) => {
          const report = formatMurcottdNativePreflightReport(status, reason)
          process.stdout.write(`${report}\n`, () => process.exit(0))
        })
        .catch(failStartup)
    } else if (
      (flag === MURCOTTD_STARTUP_PREFLIGHT_FLAG && process.argv.length === 4) ||
      (flag === MURCOTTD_PROFILE_PREFLIGHT_FLAG &&
        (process.argv.length === 4 || process.argv.length === 5))
    ) {
      void runMurcottdProfilePreflight(process.argv[3], {
        nativeFeatures: flag === MURCOTTD_PROFILE_PREFLIGHT_FLAG,
        servedUserDataPath: process.argv[4]
      })
        // The owner reads EOF; lingering native handles must not keep this probe alive.
        .then(() => process.stdout.write('', () => process.exit(0)))
        .catch(failStartup)
    } else {
      // Stdout is the readiness API; send incidental diagnostics to stderr.
      reserveServeStdoutForReadiness()
      void preflightBundledMurcottdStartup()
        .then(async (qualified) => {
          onNodePtyLoadFailure(() => void discardBundledMurcottdStartupQualification())
          // Probe before deferred node-pty loading can crash this process; skip when a slot already
          // qualified on this unchanged host or the Rust murcott-terminal-host binary passes its probe.
          const rustPtyHost = qualified ? 'ready' : await probeRustPtyHostReadiness()
          if (
            runMurcottdNativePreflightVerdict({
              qualified: rustPtyHost === 'ready',
              rustPtyHost
            }) !== 'ok'
          ) {
            forgetBundledMurcottdStartupQualification()
          }
          return main()
        })
        .then(confirmBundledMurcottdStartupQualified)
        .catch(failStartup)
    }
  } catch (error) {
    failStartup(error)
  }
}
