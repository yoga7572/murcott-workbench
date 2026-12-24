import process from 'node:process'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import type { MurcottdNativePreflightReport } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-native-preflight-report'
import {
  probeRustPtyHostReadiness,
  type RustPtyHostReadiness
} from '../../pty/rust-pty-host/rust-pty-binary-path'
import { setRuntimeTerminalUnavailableCause } from '../../runtime/terminal/launch/native-terminal-availability'
import { terminalUnavailableMessage } from '../../../shared/remote-runtime/protocol/runtime-capability-degradation'
import {
  checkNodePtyPrecondition,
  formatNodePtyPreconditionReport,
  probeLocalBuildToolchainHints,
  type NodePtyPreconditionVerdict
} from './node-pty-precondition'
import { MURCOTTD_EXIT_CONFIGURATION } from '../serve-startup/murcottd-configuration-exit'

const RUST_PTY_HOST_UNANSWERED =
  'the bundled murcott-terminal-host readiness probe did not finish in time, so nothing was established'

type NativePreflightHooks = {
  /** The slot's last launch on this unchanged host passed this probe (startup qualification). */
  qualified?: boolean
  /** Overrides Bun standalone detection (where node-pty fallback does not exist). */
  bunStandalone?: boolean
  /** The caller's murcott-terminal-host probe; only an answered failure may block a Bun standalone. */
  rustPtyHost?: RustPtyHostReadiness
  check?: () => NodePtyPreconditionVerdict
  toolchainHints?: (platform: NodeJS.Platform) => string[]
  warn?: (message: string) => void
  fail?: (message: string) => void
  exit?: (code: number) => never
}

/** Abort proven load failures before native require; inconclusive probes may still boot. */
export function runMurcottdNativePreflight(hooks: NativePreflightHooks = {}): boolean {
  return runMurcottdNativePreflightVerdict(hooks) !== 'blocked'
}

/** As runMurcottdNativePreflight, reporting the verdict: only an 'ok' may qualify the slot. */
export function runMurcottdNativePreflightVerdict(
  hooks: NativePreflightHooks = {}
): NodePtyPreconditionVerdict['status'] {
  if (hooks.qualified) {
    // Same bytes, runtime, libc and kernel as a launch whose probe passed: skip the child (≈0.1 s).
    setRuntimeTerminalUnavailableCause(null)
    return 'ok'
  }
  const fail = hooks.fail ?? ((message: string) => console.error(message))
  const exit = hooks.exit ?? ((code: number) => process.exit(code) as never)
  const warn = hooks.warn ?? ((message: string) => console.warn(message))
  if (hooks.bunStandalone ?? isBunStandaloneRuntime()) {
    if (hooks.rustPtyHost === 'unanswered') {
      setRuntimeTerminalUnavailableCause({ reason: 'unknown', detail: RUST_PTY_HOST_UNANSWERED })
      warn(`murcottd: ${RUST_PTY_HOST_UNANSWERED}`)
      return 'unverifiable'
    }
    setRuntimeTerminalUnavailableCause({
      reason: 'load_failed',
      detail: 'rust_pty_host_unavailable'
    })
    fail(
      'murcottd: rust_pty_host_unavailable — bundled murcott-terminal-host failed its readiness probe'
    )
    exit(MURCOTTD_EXIT_CONFIGURATION)
    return 'blocked'
  }
  const check = hooks.check ?? checkNodePtyPrecondition
  const verdict = check()

  if (verdict.status === 'ok') {
    // Clear stale degradation when this process probes successfully again.
    // a cause, and status.get must not keep reporting a degradation that no longer holds.
    setRuntimeTerminalUnavailableCause(null)
    return 'ok'
  }

  const reason = verdict.reason ?? 'unknown'
  setRuntimeTerminalUnavailableCause({
    reason,
    ...(verdict.detail ? { detail: verdict.detail } : {})
  })
  const message = terminalUnavailableMessage(reason, verdict.detail)

  if (verdict.status === 'blocked') {
    const hints = (hooks.toolchainHints ?? probeLocalBuildToolchainHints)(verdict.abi.platform)
    fail(`murcottd: ${formatNodePtyPreconditionReport(verdict, message, hints)}`)
    exit(MURCOTTD_EXIT_CONFIGURATION)
    return 'blocked'
  }

  // Spawn faults permit other RPCs; inconclusive probes cannot justify refusing startup.
  // host can still serve around; the second established nothing, and refusing to boot on
  // an inconclusive probe would take down hosts that work.
  warn(`murcottd: ${formatNodePtyPreconditionReport(verdict, message)}`)
  return verdict.status
}

type NativePreflightReportDeps = {
  probeRustPtyHost?: () => Promise<RustPtyHostReadiness>
  isBunStandalone?: () => boolean
  checkNodePty?: () => Promise<NodePtyPreconditionVerdict> | NodePtyPreconditionVerdict
}

/** Actively probes Rust PTY host readiness before reporting ok; falls back to node-pty only on Node. */
export async function evaluateMurcottdNativePreflightReport(
  deps: NativePreflightReportDeps = {}
): Promise<MurcottdNativePreflightReport> {
  const rustPtyHost = await (deps.probeRustPtyHost ?? probeRustPtyHostReadiness)()
  if (rustPtyHost === 'ready') {
    return { type: 'murcottd_native_preflight', status: 'ok', reason: null }
  }
  if ((deps.isBunStandalone ?? isBunStandaloneRuntime)()) {
    if (rustPtyHost === 'unanswered') {
      return { type: 'murcottd_native_preflight', status: 'unverifiable', reason: 'unknown' }
    }
    return {
      type: 'murcottd_native_preflight',
      status: 'blocked',
      reason: 'rust_pty_host_unavailable'
    }
  }
  const verdict = await (deps.checkNodePty ?? checkNodePtyPrecondition)()
  return {
    type: 'murcottd_native_preflight',
    status: verdict.status,
    reason: verdict.reason ?? null
  }
}
