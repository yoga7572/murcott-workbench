// Polls never launch past a held lasting launch refusal, however they reach the connector, and a
// stop only a poll saw lets the distro's next run launch again.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MurcottdLaunchBlockedError } from '../../managed-server/activation/murcottd-launch-blocked'
import { UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { ensureWslHostForRuntimeCall, type WslHostRuntimeCallPort } from './wsl-host-runtime-call'

const S2 = new MurcottdLaunchBlockedError('S2', false)
const world = vi.hoisted(() => ({ launches: 0, running: true }))

vi.mock('../murcottd/wsl-murcottd-deploy', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  deployAndLaunchWslMurcottd: async () => {
    world.launches += 1
    throw S2
  }
}))
vi.mock('../murcottd/wsl-murcottd-liveness-wiring', async () => {
  const { WslMurcottdLivenessSupervisor } =
    await import('../murcottd/wsl-murcottd-liveness-supervisor')
  return {
    createWslMurcottdLivenessSupervisor: (options: { manager: never }) =>
      new WslMurcottdLivenessSupervisor({
        manager: options.manager,
        readRunning: async () => ({
          status: 'confirmed',
          distros: world.running ? ['Ubuntu'] : []
        }),
        readIdentity: async () => null,
        openWatch: async () => ({
          signal: 'refused',
          onExit: () => {},
          close: () => {},
          proving: () => false
        }),
        collectCensus: async () => UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
        hasUserVisibleWork: () => true,
        deferUntilRunning: () => {},
        schedule: () => ({ cancel: () => {} })
      })
  }
})
vi.mock('../discovery/wsl-distro-holder', () => ({
  createWslDistroHolder: () => ({ ensureHeld: async () => {} })
}))
vi.mock('../discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readSettledConfirmedRunningWslDistros: async () => ({
    status: 'confirmed',
    distros: world.running ? ['Ubuntu'] : []
  }),
  wasWslDistroLastSeenRunningSettled: () => world.running
}))

const { createWslHostConnector } = await import('./wsl-host-connector')

function pollPort() {
  const connector = createWslHostConnector({
    userDataPath: '/tmp',
    onChange: () => {},
    hasUserVisibleWork: () => true,
    isKnownDistro: () => true,
    runtime: {
      isReady: async () => false,
      call: async () => null,
      census: async () => UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS
    },
    isEnabled: () => true
  })
  const running = { resume: () => {} }
  const port: WslHostRuntimeCallPort = {
    record: {
      kind: 'wsl',
      distro: 'Ubuntu',
      localPort: 41000,
      remotePort: 6800,
      environmentId: 'wsl:ubuntu',
      createdAt: 1
    },
    connector,
    deps: {
      isEnabled: () => true,
      hasServerFiles: () => true,
      userDataPath: () => '/tmp',
      publish: () => {},
      pairingChanged: () => {},
      ready: () => {},
      removed: () => {},
      deferUntilRunning: (_distro, _key, task) => {
        running.resume = () => void task()
      }
    },
    removing: new Set<string>(),
    parked: new Set<string>(),
    isVisible: () => true,
    readyGeneration: () => 1,
    retireConnectionChange: () => {},
    publishStopped: () => {},
    publishReady: () => {},
    retry: () => ensureWslHostForRuntimeCall('wsl:ubuntu', port),
    background: true
  }
  return { connector, port, running }
}

beforeEach(() => {
  world.launches = 0
  world.running = true
})

describe('WSL host polls after a lasting launch refusal', () => {
  it('launches nothing for polls that arrive together', async () => {
    const { port } = pollPort()
    await expect(ensureWslHostForRuntimeCall('wsl:ubuntu', port)).rejects.toBe(S2)
    const polls = await Promise.allSettled([
      ensureWslHostForRuntimeCall('wsl:ubuntu', port),
      ensureWslHostForRuntimeCall('wsl:ubuntu', port),
      ensureWslHostForRuntimeCall('wsl:ubuntu', port)
    ])
    expect(polls.map((poll) => poll.status)).toEqual(['rejected', 'rejected', 'rejected'])
    expect(world.launches).toBe(1)
  })

  it('launches again once a poll saw the distro stop and it runs again', async () => {
    const { port, running } = pollPort()
    await expect(ensureWslHostForRuntimeCall('wsl:ubuntu', port)).rejects.toBe(S2)
    world.running = false
    await expect(ensureWslHostForRuntimeCall('wsl:ubuntu', port)).rejects.toThrow()
    world.running = true
    running.resume()
    await vi.waitFor(() => expect(world.launches).toBe(2))
  })
})
