import { afterEach, describe, expect, it, vi } from 'vitest'
import { MURCOTTD_EXIT_CONFIGURATION } from '../serve-startup/murcottd-configuration-exit'
import {
  evaluateMurcottdNativePreflightReport,
  runMurcottdNativePreflightVerdict
} from './murcottd-native-preflight'
import type { NodePtyPreconditionVerdict } from './node-pty-precondition'
import { setRuntimeTerminalUnavailableCause } from '../../runtime/terminal/launch/native-terminal-availability'

const stubAbi = {
  platform: 'linux' as const,
  arch: 'x64' as const,
  libc: 'glibc' as const,
  glibcVersion: '2.35',
  nodeAbi: '127'
}

describe('evaluateMurcottdNativePreflightReport', () => {
  it('returns ok when a verified Rust PTY host binary passes its readiness probe', async () => {
    const checkNodePty = vi.fn()
    const report = await evaluateMurcottdNativePreflightReport({
      probeRustPtyHost: async () => 'ready',
      isBunStandalone: () => true,
      checkNodePty
    })
    expect(report).toEqual({ type: 'murcottd_native_preflight', status: 'ok', reason: null })
    expect(checkNodePty).not.toHaveBeenCalled()
  })

  it('reports blocked under Bun standalone when no Rust PTY host binary passes the probe', async () => {
    const checkNodePty = vi.fn()
    const report = await evaluateMurcottdNativePreflightReport({
      probeRustPtyHost: async () => 'unavailable',
      isBunStandalone: () => true,
      checkNodePty
    })
    expect(report).toEqual({
      type: 'murcottd_native_preflight',
      status: 'blocked',
      reason: 'rust_pty_host_unavailable'
    })
    expect(checkNodePty).not.toHaveBeenCalled()
  })

  it('reports unverifiable, not blocked, under Bun standalone when the probe never answered', async () => {
    const report = await evaluateMurcottdNativePreflightReport({
      probeRustPtyHost: async () => 'unanswered',
      isBunStandalone: () => true
    })
    expect(report).toEqual({
      type: 'murcottd_native_preflight',
      status: 'unverifiable',
      reason: 'unknown'
    })
  })

  it('falls back to node-pty precondition on Node when Rust PTY host probe fails', async () => {
    const fallbackVerdict: NodePtyPreconditionVerdict = {
      status: 'blocked',
      slot: 'linux-x64-glibc',
      abi: stubAbi,
      reason: 'load_failed'
    }
    const checkNodePty = vi.fn(() => fallbackVerdict)
    const report = await evaluateMurcottdNativePreflightReport({
      probeRustPtyHost: async () => 'unavailable',
      isBunStandalone: () => false,
      checkNodePty
    })
    expect(checkNodePty).toHaveBeenCalledTimes(1)
    expect(report).toEqual({
      type: 'murcottd_native_preflight',
      status: 'blocked',
      reason: 'load_failed'
    })
  })
})

describe('runMurcottdNativePreflightVerdict on Bun standalone', () => {
  // The verdict records the terminal cause at module scope; shared-worker files reuse that module,
  // so a leftover cause would surface as a terminal degradation in later files' runtime status.
  afterEach(() => {
    setRuntimeTerminalUnavailableCause(null)
  })

  it('reports rust_pty_host_unavailable without running node-pty precondition when unqualified', () => {
    const check = vi.fn()
    const fail = vi.fn()
    const exit = vi.fn((code: number) => {
      throw new Error(`exit:${code}`)
    })
    expect(() =>
      runMurcottdNativePreflightVerdict({
        qualified: false,
        bunStandalone: true,
        check,
        fail,
        exit
      })
    ).toThrow(`exit:${MURCOTTD_EXIT_CONFIGURATION}`)
    expect(check).not.toHaveBeenCalled()
    expect(fail).toHaveBeenCalledWith(expect.stringContaining('rust_pty_host_unavailable'))
  })

  it('keeps booting unqualified when the Rust PTY host probe never answered', () => {
    const exit = vi.fn((code: number) => {
      throw new Error(`exit:${code}`)
    })
    expect(
      runMurcottdNativePreflightVerdict({
        qualified: false,
        bunStandalone: true,
        rustPtyHost: 'unanswered',
        warn: () => {},
        exit
      })
    ).toBe('unverifiable')
    expect(exit).not.toHaveBeenCalled()
  })
})
