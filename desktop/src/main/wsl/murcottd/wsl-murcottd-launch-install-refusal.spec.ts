// @murcott-isolated-worker -- vi.mock stands in for the deploy's distro hold, recovery and install steps.
// #49559: the launch connect never installs a server, never keeps a distro held for one, and its
// refusal is quiet so the host stays neutral.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import {
  isQuietConnectFailure,
  WslMurcottdNotInstalledError
} from './wsl-murcottd-connection-errors'
import { wslConnectDeploySpawns } from './wsl-murcottd-connect-stop-fence'
import { deployAndLaunchWslMurcottd } from './wsl-murcottd-deploy'
import { MurcottdLaunchBlockedError } from '../../managed-server/activation/murcottd-launch-blocked'
import { retryableConnectFailure } from '../host-lifecycle/wsl-host-connect-failure'

type Steps = {
  held: 'spawned' | 'adopted'
  active: string | null
  materialize: ReturnType<typeof vi.fn>
  recovery: object
}
const steps = vi.hoisted((): Steps => ({
  held: 'spawned',
  active: null,
  materialize: vi.fn(async () => '/tmp/murcottd'),
  recovery: { outcome: 'none' }
}))
vi.mock('./wsl-murcottd-held-context', () => ({
  holdWslDistroWithContext: async () => ({
    context: { activationRecord: { active: steps.active }, serverTarget: {} },
    connectState: null,
    launchIdentity: { holder: steps.held, linuxUser: null, defaultLinuxUser: null }
  })
}))
vi.mock('../../managed-server/lifecycle/murcottd-managed-runtime-context', async (original) => ({
  ...(await original<object>()),
  managedMurcottdSlot: () => ({})
}))
vi.mock('./wsl-murcottd-connect-state-snapshot', () => ({
  wslMurcottdConnectStateHints: () => ({ instanceLock: () => undefined })
}))
vi.mock('../../managed-server/activation/murcottd-activation-recovery', () => ({
  recoverInterruptedMurcottdActivation: async () => steps.recovery
}))
vi.mock('./wsl-murcottd-instance-adoption', () => ({
  adoptUnrecordedWslMurcottd: async () => ({ outcome: 'none' })
}))
vi.mock('../../murcottd/artifact-slots/murcottd-artifact-materializer', () => ({
  materializeMurcottdArtifact: steps.materialize
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps never use it
const transport = {} as MurcottdHostTransport

function holder(): { holder: WslDistroHolder; release: ReturnType<typeof vi.fn> } {
  const release = vi.fn(async () => ({ state: 'none' }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal only releases
  return { holder: { release } as unknown as WslDistroHolder, release }
}

const deploy = (fake: WslDistroHolder) =>
  deployAndLaunchWslMurcottd('Ubuntu', {
    holder: fake,
    requireInstalled: true,
    createTransport: () => transport,
    readRegistryId: async () => null
  })

beforeEach(() => {
  steps.held = 'spawned'
  steps.active = null
  steps.materialize.mockClear()
  steps.recovery = { outcome: 'none' }
})

describe('launch connect whose interrupted-activation relaunch the slot guard refuses', () => {
  it('rethrows the typed refusal, so a lasting one ends the reconnect ladder at once', async () => {
    const launchBlocked = new MurcottdLaunchBlockedError('S2', false, { context: 'recovery' })
    steps.recovery = {
      outcome: 'refused',
      verdict: 'unverifiable',
      code: 'murcottd_recovery_launch_blocked',
      reason: launchBlocked.message,
      launchBlocked
    }
    const error = await deploy(holder().holder).catch((caught: unknown) => caught)
    expect(error).toBe(launchBlocked)
    expect(retryableConnectFailure('Ubuntu', error)).toBe(launchBlocked)
  })
})

describe('launch connect install refusal', () => {
  it('refuses before materializing anything and lets go of the holder it spawned', async () => {
    const fake = holder()
    await expect(deploy(fake.holder)).rejects.toBeInstanceOf(WslMurcottdNotInstalledError)
    expect(steps.materialize).not.toHaveBeenCalled()
    expect(fake.release).toHaveBeenCalledWith('Ubuntu')
  })

  it('keeps a holder it only adopted: that one predates this connect', async () => {
    steps.held = 'adopted'
    const fake = holder()
    await expect(deploy(fake.holder)).rejects.toBeInstanceOf(WslMurcottdNotInstalledError)
    expect(fake.release).not.toHaveBeenCalled()
  })

  it('is quiet, and rides with a no-boot connect into its deploy options', () => {
    expect(isQuietConnectFailure(new WslMurcottdNotInstalledError('Ubuntu'))).toBe(true)
    const spawns = wslConnectDeploySpawns(
      'Ubuntu',
      transport,
      {},
      { requireRunning: async () => true, requireInstalled: true }
    )
    expect(spawns.options.requireInstalled).toBe(true)
    spawns.dispose()
    expect(wslConnectDeploySpawns('Ubuntu', transport, {}, {}).options.requireInstalled).toBe(
      undefined
    )
  })
})

describe('Add progress stages', () => {
  it('never says the distro is starting: an Add reports a real boot before the deploy runs', async () => {
    const onStage = vi.fn()
    await expect(
      deployAndLaunchWslMurcottd('Ubuntu', {
        holder: holder().holder,
        requireInstalled: true,
        createTransport: () => transport,
        readRegistryId: async () => null,
        onStage
      })
    ).rejects.toBeInstanceOf(WslMurcottdNotInstalledError)
    expect(onStage).not.toHaveBeenCalledWith('starting-distro')
  })
})
