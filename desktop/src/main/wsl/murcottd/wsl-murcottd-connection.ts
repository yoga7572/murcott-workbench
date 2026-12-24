/** One in-memory connection per distro: C4 launch, C5 stdio bridge and loopback-rewritten pairing. Rebind when murcottd moves ports; C7 persists onChange results. */
import type {
  WslMurcottdConnection,
  WslMurcottdConnectionDependencies
} from './wsl-murcottd-connection-types'
import {
  assertWslDistroMayStart,
  isQuietConnectFailure,
  WslMurcottdConnectionSupersededError,
  WslMurcottdLaunchDeferredError,
  joinUnlessRefused,
  wslConnectFailureStatus
} from './wsl-murcottd-connection-errors'
import type { WslHostUpdateIntent } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { StartedPortForward } from '../../ssh/port-forwarding/ssh-port-forward-provider'
import {
  wslAddProgressReporter,
  type WslMurcottdConnectionStatus
} from './wsl-murcottd-connection-status'
import { wslDistroHolderKey } from '../discovery/wsl-distro-holder-record'
import { defaultWslMurcottdEnvironmentId, deployAndLaunchWslMurcottd } from './wsl-murcottd-deploy'
import type { WslMurcottdLaunch } from './wsl-murcottd-launch-contract'
import { createWslMurcottdHostTransport } from './wsl-murcottd-host-transport'
import { resolveWslMurcottdPairing } from './wsl-murcottd-pairing-identity'
import * as pairing from './wsl-murcottd-connect-pairing'
import { trackWslMurcottdHostEnvironment } from './wsl-murcottd-host-environments'
import { listenWslMurcottdStdioBridgeOnPreferredPort } from './wsl-murcottd-stdio-bridge'
import { refreshedWslMurcottdConnection } from './wsl-murcottd-connection-refresh'
import { wslConnectDeploySpawns } from './wsl-murcottd-connect-stop-fence'
import {
  assertBackgroundStillRunning,
  gateTransportOnBackgroundStops
} from './wsl-murcottd-background-stop-fences'

export type WslMurcottdConnectOptions = pairing.WslConnectPairingOptions & {
  environmentId?: string
  label?: string
  /** Rebinds a port a persisted pairing offer already names; 0 or absent picks a free one. */
  localPort?: number
  intent?: WslHostUpdateIntent
  signal?: AbortSignal
  /** What `onChange` reports while this connect runs and once it is ready (liveness recovery). */
  status?: WslMurcottdConnectStatus
  /** E9 no-boot reconnect: refuse unless this confirms the distro runs, right before any spawn. */
  requireRunning?: (distro: string) => Promise<boolean>
}

type WslMurcottdConnectStatus = {
  pending: WslMurcottdConnectionStatus
  ready: WslMurcottdConnectionStatus
}

const CONNECTING: WslMurcottdConnectionStatus = { state: 'connecting' }
const READY: WslMurcottdConnectionStatus = { state: 'ready', census: null }

type ActiveWslMurcottdConnection = {
  connection: WslMurcottdConnection
  forward: StartedPortForward
}

type InFlightWslMurcottdConnect = { promise: Promise<WslMurcottdConnection>; noBoot: boolean }

export class WslMurcottdConnectionManager {
  private readonly active = new Map<string, ActiveWslMurcottdConnection>()
  private readonly inFlight = new Map<string, InFlightWslMurcottdConnect>()
  private readonly generations = new Map<string, number>()

  constructor(private readonly dependencies: WslMurcottdConnectionDependencies = {}) {}

  /** Joins a connect already running for this distro rather than racing a second bridge. */
  ensure(distro: string, options: WslMurcottdConnectOptions = {}): Promise<WslMurcottdConnection> {
    const name = distro.trim()
    if (!name) {
      return Promise.reject(new Error('A WSL distro name is required'))
    }
    const key = wslDistroHolderKey(name)
    const pending = this.inFlight.get(key)
    if (pending) {
      if (pairing.joinsPendingConnect(options) && (!pending.noBoot || options.requireRunning)) {
        return joinUnlessRefused(pending.promise, options, () => this.ensure(distro, options))
      }
      // Update/Force needs its own deploy, and a connect that may boot can't ride on one that may
      // not (it would refuse a stopped distro the user asked for); run after it instead.
      const generation = this.generation(key)
      return pending.promise
        .catch(() => {})
        .then(() => {
          if (this.generation(key) !== generation) {
            throw new WslMurcottdConnectionSupersededError(name)
          }
          return this.ensure(distro, options)
        })
    }
    const status = options.status ?? { pending: CONNECTING, ready: READY }
    // Unchanged live refresh stays quiet; liveness recovery must publish.
    // A no-boot connect may be refused quietly, so it must not leave the row on "Connecting";
    // an explicit status (liveness recovery) is still published.
    if (options.status || (!this.active.has(key) && !options.requireRunning)) {
      this.dependencies.onChange?.(name, this.get(name), status.pending)
    }
    const operation = this.connect(name, key, options, status).catch((error: unknown) => {
      // Liveness owns reconnect status; superseded and no-boot-refused connects publish nothing.
      if (!options.status && !isQuietConnectFailure(error)) {
        this.dependencies.onChange?.(name, this.get(name), wslConnectFailureStatus(error))
      }
      throw error
    })
    const tracked: Promise<WslMurcottdConnection> = operation.finally(() => {
      if (this.inFlight.get(key)?.promise === tracked) {
        this.inFlight.delete(key)
      }
    })
    this.inFlight.set(key, { promise: tracked, noBoot: Boolean(options.requireRunning) })
    return tracked
  }

  /** Prefer persisted enrollment; only unrecorded hosts fall back to their live connection offer. */
  private async enrolledOffer(key: string, environmentId: string): Promise<PairingOffer | null> {
    const current = this.active.get(key)?.connection
    return (
      (await this.dependencies.getPairingOffer?.(environmentId)) ??
      (current?.environmentId === environmentId ? parsePairingCode(current.pairingOffer) : null)
    )
  }

  get(distro: string): WslMurcottdConnection | null {
    return this.active.get(wslDistroHolderKey(distro))?.connection ?? null
  }

  /** A connect is running for this distro, so `get` may still name the server it replaces. */
  isConnecting(distro: string): boolean {
    return this.inFlight.has(wslDistroHolderKey(distro))
  }

  /** Liveness reports a status change for a distro, with whatever connection it has now. */
  publish(distro: string, status: WslMurcottdConnectionStatus): void {
    this.dependencies.onChange?.(distro, this.get(distro), status)
  }

  list(): WslMurcottdConnection[] {
    return [...this.active.values()].map((entry) => entry.connection)
  }

  async close(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    this.generations.set(key, this.generation(key) + 1)
    const entry = this.active.get(key)
    if (!entry) {
      return
    }
    await this.drop(key, entry)
    this.dependencies.onChange?.(entry.connection.distro, null, { state: 'closed' })
  }

  /**
   * Ends the loopback listener but keeps the published status: once murcottd idled out or the distro
   * stopped, any dial to it would spawn wsl.exe and boot the distro again.
   */
  async retireListener(distro: string): Promise<void> {
    const key = wslDistroHolderKey(distro)
    const entry = this.active.get(key)
    // A user connect in flight owns the next entry; retiring it would undo that connect.
    if (entry && !this.inFlight.has(key)) {
      await this.drop(key, entry)
    }
  }

  /** Retires one bridge; unlike close, a connect queued behind it still runs. */
  private async drop(key: string, entry: ActiveWslMurcottdConnection): Promise<void> {
    if (this.active.get(key) === entry) {
      this.active.delete(key)
    }
    await entry.forward.close()
    trackWslMurcottdHostEnvironment(entry.connection, null)
  }

  async dispose(): Promise<void> {
    const keys = new Set([...this.active.keys(), ...this.inFlight.keys()])
    await Promise.all([...keys].map((key) => this.close(key)))
  }

  private generation(key: string): number {
    return this.generations.get(key) ?? 0
  }

  private async connect(
    distro: string,
    key: string,
    options: WslMurcottdConnectOptions,
    status: WslMurcottdConnectStatus
  ): Promise<WslMurcottdConnection> {
    // Taken before any await, so a close during the running-list read still supersedes this.
    const generation = this.generation(key)
    const stillCurrent = (): boolean => this.generation(key) === generation
    await assertWslDistroMayStart(distro, options.requireRunning, stillCurrent)
    const environmentId = options.environmentId ?? defaultWslMurcottdEnvironmentId(distro)
    const label = options.label ?? distro
    const target = { kind: 'wsl', id: environmentId, distro, label } as const
    const transport =
      this.dependencies.createTransport?.(target) ?? createWslMurcottdHostTransport({ target })
    const spawns = wslConnectDeploySpawns(distro, transport, this.dependencies, options)
    // Past a dial killed unasked (a terminate's first sign), a background connect proves it runs.
    const assertLive = async (): Promise<void> => {
      if (!stillCurrent()) {
        throw new WslMurcottdConnectionSupersededError(distro)
      }
      spawns.fence?.assertNotStopped()
      await assertBackgroundStillRunning(distro)
    }
    // Only a connect that showed "Connecting" says what it waits for and which step it is on.
    const quietProgress = Boolean(options.status || options.requireRunning)
    // A no-boot connect stays fenced until it ends: its listener's dials (pairing check) and a
    // pairing repair spawn wsl.exe after the deploy, and a stop heard then must refuse them (E9).
    try {
      // Relaunch stopped murcottd on each connect so distro restarts recover.
      const launch = await (this.dependencies.deployAndLaunch ?? deployAndLaunchWslMurcottd)(
        distro,
        {
          environmentId,
          label,
          intent: options.intent,
          pastLiveTerminals: options.pastLiveTerminals,
          pairedOffer: options.freshPairing ? null : await this.enrolledOffer(key, environmentId),
          signal: options.signal,
          ...wslAddProgressReporter((pending) => {
            if (!quietProgress && !this.active.has(key) && stillCurrent()) {
              this.dependencies.onChange?.(distro, null, pending)
            }
          }),
          ...spawns.options
        }
      )
      if (launch.outcome === 'deferred') {
        throw new WslMurcottdLaunchDeferredError(launch)
      }
      await assertLive()
      const current = this.active.get(key)
      const enrolled = () => this.enrolledOffer(key, environmentId)
      const { paired, recovery, verifyIdentity } = await pairing.wslConnectPairing(
        this.dependencies,
        options,
        { environmentId, distro, enrolled }
      )
      if (
        current &&
        current.connection.remotePort === launch.port &&
        current.connection.environmentId === environmentId
      ) {
        const pairingOffer = await resolveWslMurcottdPairing(
          launch,
          current.connection.localPort,
          paired,
          verifyIdentity,
          recovery
        ).catch(async (error: unknown) => {
          // Retire the rejected bridge or publishing its stale token would overwrite pairing repaired by the gate.
          await this.drop(key, current)
          throw error
        })
        // A refused check dial reads as an unanswered bridge, which alone would not fail this.
        await assertLive()
        const announce = options.status ? status.ready : null
        return this.refreshOffer(key, current, launch, pairingOffer, announce)
      }
      // Port changes invalidate the old bridge; reuse its local port, else the recorded one, when possible.
      const preferredLocalPort =
        current?.connection.localPort ??
        options.localPort ??
        (await this.dependencies.recordedLocalPort?.(environmentId)) ??
        0
      if (current) {
        await this.drop(key, current)
        this.dependencies.onChange?.(distro, null, status.pending)
      }
      // Every dial (check, pairing, census, panes) honors a background sequence's held fence.
      const forward = await listenWslMurcottdStdioBridgeOnPreferredPort(
        gateTransportOnBackgroundStops(transport, distro),
        {
          environmentId,
          distro,
          remotePort: launch.port,
          localPort: preferredLocalPort,
          label: `Murcott server in WSL: ${label}`
        },
        this.dependencies.listen
      )
      try {
        await assertLive()
        const pairingOffer = await resolveWslMurcottdPairing(
          launch,
          forward.entry.localPort,
          paired,
          verifyIdentity,
          recovery
        )
        await assertLive()
        const entry: ActiveWslMurcottdConnection = {
          forward,
          connection: {
            distro,
            environmentId,
            localPort: forward.entry.localPort,
            remotePort: launch.port,
            fullVersion: launch.fullVersion,
            pid: launch.pid,
            linuxUser: launch.linuxUser,
            defaultLinuxUser: launch.defaultLinuxUser,
            pairingOffer,
            deferredUpdate: launch.deferredUpdate ?? null,
            close: () => this.closeEntry(key, entry)
          }
        }
        this.active.set(key, entry)
        trackWslMurcottdHostEnvironment(entry.connection, entry.connection)
        this.dependencies.onChange?.(distro, entry.connection, status.ready)
        return entry.connection
      } catch (error) {
        await forward.close()
        throw error
      }
    } finally {
      spawns.dispose()
    }
  }

  private refreshOffer(
    key: string,
    entry: ActiveWslMurcottdConnection,
    launch: Extract<WslMurcottdLaunch, { outcome: 'ready' }>,
    pairingOffer: string,
    /** Reported even when nothing changed; null stays quiet then. */
    announce: WslMurcottdConnectionStatus | null
  ): WslMurcottdConnection {
    const refreshed = refreshedWslMurcottdConnection(entry.connection, launch, pairingOffer)
    if (refreshed) {
      entry.connection = refreshed
      this.active.set(key, entry)
    }
    trackWslMurcottdHostEnvironment(entry.connection, entry.connection)
    if (refreshed || announce) {
      this.dependencies.onChange?.(entry.connection.distro, entry.connection, announce ?? READY)
    }
    return entry.connection
  }

  private async closeEntry(key: string, entry: ActiveWslMurcottdConnection): Promise<void> {
    if (this.active.get(key) === entry) {
      await this.close(key)
    }
  }
}
