/** Stop terminals by handle, then managed-decommission murcottd/daemon. Claim stopped only with zero-session census, exact serving-murcottd identity and retired daemon evidence. */
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { errorMessage } from '../../../shared/errors/error-message'
import type { MurcottdDecommissionResult } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-decommission'
import { MURCOTTD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { RuntimeTerminalListResult } from '../../../shared/terminal/runtime/runtime-terminal-contracts'
import { wslHostServerStopReason } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-failure-copy'
import type { WslHostServerStop } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import { readRemoteMurcottdManagedStopTarget } from '../../managed-server/lifecycle/murcottd-managed-remote-stop'
import { managedMurcottdSlot } from '../../managed-server/lifecycle/murcottd-managed-runtime-context'
import { resolveMurcottdRemoteContext } from '../../managed-server/install/murcottd-remote-context'
import { decommissionRemoteMurcottd } from '../../managed-server/install/murcottd-remote-decommission'
import type { WslMurcottdHostTarget } from '../murcottd/wsl-murcottd-host-target'
import { readWslHostPeerDesktops, type WslHostPeerDesktops } from './wsl-host-peer-desktops'

const CENSUS_ATTEMPTS = 20
const CENSUS_INTERVAL_MS = 250

/** A terminal Murcott asked to close but that may still run, named so the user can find it. */
export type WslHostTerminalLeftover = { handle: string; worktreeId: string; reason: string }

export type WslHostServerStopSteps = {
  /** Which other desktops share this server; throws when it can't say. */
  peerDesktops: () => Promise<WslHostPeerDesktops>
  /** Closes every terminal murcottd runs; returns the ones that refused instead of stopping. */
  endTerminals: () => Promise<WslHostTerminalLeftover[]>
  census: () => Promise<MurcottdTerminalCensus>
  /** The runtime id of the murcottd the bridge is serving; read before the bridge closes. */
  servingRuntimeId: () => Promise<string | null>
  /** After the bridge closed: liveness must not see this exit as a crash to recover. */
  closeBridge: () => Promise<void>
  decommission: (
    census: MurcottdTerminalCensus,
    servingRuntimeId: string | null
  ) => Promise<MurcottdDecommissionResult>
  sleep?: (ms: number) => Promise<void>
  /** A census that already waits on its own needs no retries; default 20, 250 ms apart. */
  censusAttempts?: number
}

function describeLeftovers(leftovers: readonly WslHostTerminalLeftover[]): string {
  return leftovers
    .map((leftover) => `${leftover.handle} (${leftover.worktreeId}): ${leftover.reason}`)
    .join('; ')
}

export async function stopWslHostServer(steps: WslHostServerStopSteps): Promise<WslHostServerStop> {
  const sleep = steps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
  const problems: string[] = []
  // Anything proven still running makes the stop `live`; only doubt leaves it `unverifiable`.
  let provenLive = false
  // Another Murcott using this server keeps it: only this desktop lets go (R39).
  let peers: WslHostPeerDesktops
  try {
    peers = await steps.peerDesktops()
  } catch (error) {
    await steps.closeBridge()
    return {
      stopped: false,
      verdict: 'unverifiable',
      ...wslHostServerStopReason('peerCheckFailed', { detail: errorMessage(error) })
    }
  }
  if (peers.kind === 'shared') {
    await steps.closeBridge()
    return { stopped: true, keptForOtherDesktops: peers.names }
  }
  if (peers.kind === 'unsupported') {
    console.warn(
      '[wsl-hosts] This WSL host’s server predates the shared-host check; removing it ends its terminals for every Murcott using it.'
    )
  }
  let leftovers: WslHostTerminalLeftover[] = []
  try {
    leftovers = await steps.endTerminals()
  } catch (error) {
    problems.push(`Murcott couldn’t list the host’s terminals: ${errorMessage(error)}`)
  }
  // PTY close is not shell-exit proof; wait for zero-session census.
  let census = await steps.census()
  const attempts = steps.censusAttempts ?? CENSUS_ATTEMPTS
  for (let attempt = 1; attempt < attempts && census.liveSessions !== 0; attempt += 1) {
    await sleep(CENSUS_INTERVAL_MS)
    census = await steps.census()
  }
  const servingRuntimeId = await steps.servingRuntimeId().catch(() => null)
  await steps.closeBridge()
  if (leftovers.length > 0) {
    provenLive = true
    problems.push(`Terminals that refused to close: ${describeLeftovers(leftovers)}`)
  }
  if (census.liveSessions !== null && census.liveSessions > 0) {
    provenLive = true
  }
  if (census.liveSessions !== 0) {
    problems.push(
      census.liveSessions === null
        ? 'The terminal daemon did not answer a session count.'
        : `${census.liveSessions} terminal session${census.liveSessions === 1 ? '' : 's'} kept running.`
    )
  }
  // Decommission still verifies/refuses live sessions; retain its evidence.
  const result = await steps.decommission(census, servingRuntimeId)
  if (result.outcome === 'refused') {
    provenLive ||= result.verdict === 'live'
    problems.push(`Murcott’s server kept running: ${result.reason}`)
  } else if (result.retirement !== 'retired') {
    provenLive ||= result.retirement === 'live'
    problems.push('Murcott’s server stopped, but its terminal daemon is still running.')
  }
  return problems.length === 0
    ? { stopped: true }
    : {
        stopped: false,
        reason: problems.join(' '),
        verdict: provenLive ? 'live' : 'unverifiable'
      }
}

/** Use saved environment pairing and routed RPC for removal, never the bridge's raw pairing offer. */
export type WslHostRuntimeAccess = {
  isReady?: (environmentId: string) => boolean | Promise<boolean>
  call: (environmentId: string, method: string, params: unknown) => Promise<unknown>
  census: (environmentId: string) => Promise<MurcottdTerminalCensus>
}

// Only what removal reads from each live terminal.
const TerminalHandlesSchema = lazyZodSchema(
  () =>
    z.object({
      terminals: z.array(z.object({ handle: z.string().min(1), worktreeId: z.string() }))
    }) satisfies z.ZodType<{
      terminals: Pick<RuntimeTerminalListResult['terminals'][number], 'handle' | 'worktreeId'>[]
    }>
)

const RuntimeIdSchema = lazyZodSchema(() => z.object({ runtimeId: z.string().min(1) }))

/** Closing terminals, counting what is left and naming the serving murcottd, all through its RPC. */
export function wslHostRuntimeStopSteps(
  access: WslHostRuntimeAccess,
  environmentId: string
): Pick<WslHostServerStopSteps, 'peerDesktops' | 'endTerminals' | 'census' | 'servingRuntimeId'> {
  return {
    peerDesktops: () =>
      readWslHostPeerDesktops((method, params) => access.call(environmentId, method, params)),
    endTerminals: async () => {
      const list = TerminalHandlesSchema.parse(
        await access.call(environmentId, 'terminal.list', { limit: 1000, includePreview: false })
      )
      const leftovers: WslHostTerminalLeftover[] = []
      // Close by handle so deleted-project terminals remain addressable; one refusal must not skip other terminals/server stop.
      for (const terminal of list.terminals) {
        try {
          await access.call(environmentId, 'terminal.close', { terminal: terminal.handle })
        } catch (error) {
          leftovers.push({ ...terminal, reason: errorMessage(error) })
        }
      }
      return leftovers
    },
    census: () => access.census(environmentId),
    servingRuntimeId: async () =>
      RuntimeIdSchema.parse(await access.call(environmentId, 'status.get', undefined)).runtimeId
  }
}

/** After bridge close, decommission via wsl.exe only if recorded active murcottd matches the previously serving runtime; re-add may have adopted another instance. */
export function decommissionWslHostMurcottd(
  target: WslMurcottdHostTarget,
  transport: MurcottdHostTransport
): WslHostServerStopSteps['decommission'] {
  return async (census, servingRuntimeId) => {
    const context = await resolveMurcottdRemoteContext(target, transport)
    const slot = managedMurcottdSlot(context, MURCOTTD_MANAGED_REMOTE_PORT)
    const active = context.activationRecord.active
    if (active) {
      const stopTarget = await readRemoteMurcottdManagedStopTarget(slot, active)
      const recordedRuntimeId = stopTarget.state === 'ready' ? stopTarget.context.runtimeId : null
      if (!servingRuntimeId || recordedRuntimeId !== servingRuntimeId) {
        return {
          outcome: 'refused',
          verdict: 'unverifiable',
          code: 'murcottd_wsl_host_serving_instance_unproven',
          reason:
            'the murcottd this computer was connected to is not the one the distro records as active, so Murcott could not prove it stopped.'
        }
      }
    }
    return decommissionRemoteMurcottd({ ...slot, record: context.activationRecord, census })
  }
}
