// @murcott-isolated-worker -- vi.mock stands in for every deploy step before the ready answer.
// A WSL connect that ends ready launched nothing of its own (an admission served the running
// server), yet it proves the host serves: an earlier run of launch refusals there is over.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  endMurcottdLaunchBlockStreak,
  murcottdLaunchBlockStreakKey,
  retryMurcottdLaunchBlock,
  setMurcottdLaunchBlockClockForTests
} from '../../managed-server/activation/murcottd-launch-blocked'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { deployAndLaunchWslMurcottd } from './wsl-murcottd-deploy'

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0', getPath: () => '/tmp/murcott-user-data' })
}))
vi.mock('./wsl-murcottd-held-context', () => ({
  holdWslDistroWithContext: async () => ({
    context: { activationRecord: { active: '0.1.0+aa01' }, serverTarget: {} },
    connectState: null,
    launchIdentity: { holder: 'adopted', linuxUser: null, defaultLinuxUser: null }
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
  recoverInterruptedMurcottdActivation: async () => ({ outcome: 'none' })
}))
vi.mock('./wsl-murcottd-instance-adoption', () => ({
  adoptUnrecordedWslMurcottd: async () => ({ outcome: 'none' })
}))
vi.mock('./wsl-murcottd-install-refusal', () => ({ refuseUninstalled: async () => {} }))
vi.mock('../../murcottd/artifact-slots/murcottd-artifact-materializer', () => ({
  materializeMurcottdArtifact: async () => '/tmp/murcottd'
}))
vi.mock('../../managed-server/install/remote-versioned-install', async (original) => ({
  ...(await original<object>()),
  readLocalFullVersion: () => '0.1.0+aa01'
}))
vi.mock('../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves', () => ({
  isWslMoveUnderwayOnHost: () => false
}))
vi.mock('./wsl-murcottd-active-probe', async (original) => ({
  ...(await original<object>()),
  readWslMurcottdPid: async () => 42
}))
// The admission serves the running server through the deploy's own ready answer.
vi.mock('./wsl-murcottd-update-admission', async (original) => ({
  ...(await original<object>()),
  admitWslMurcottdLaunch: async (
    _admission: unknown,
    _name: string,
    readyLaunch: (serving: { fullVersion: string; readiness: object }) => Promise<object>
  ) => readyLaunch({ fullVersion: '0.1.0+aa01', readiness: {} })
}))

const transport = {
  getTarget: () => ({ kind: 'wsl', id: 'wsl:Ubuntu', distro: 'Ubuntu', label: 'Ubuntu' })
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps only name the target.
const conn = transport as unknown as MurcottdHostTransport
const key = murcottdLaunchBlockStreakKey(
  conn,
  '/home/u/.murcott-remote/.murcottd-activation-transaction'
)
let clockMs = 0

beforeEach(() => {
  clockMs = 0
  setMurcottdLaunchBlockClockForTests(() => clockMs)
})

afterEach(() => {
  setMurcottdLaunchBlockClockForTests(null)
  endMurcottdLaunchBlockStreak(key)
})

describe('a WSL connect that ends ready', () => {
  it('ends the host’s run of launch refusals', async () => {
    expect(retryMurcottdLaunchBlock(key, 'M1')).toBe(true)
    clockMs += 40_000
    expect(retryMurcottdLaunchBlock(key, 'M1')).toBe(true)
    const launch = await deployAndLaunchWslMurcottd('Ubuntu', {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an adopted holder is never released.
      holder: {} as WslDistroHolder,
      createTransport: () => conn,
      readRegistryId: async () => null
    })
    expect(launch).toMatchObject({ outcome: 'ready', pid: 42 })
    // Without the reset this third refusal, 40 s after the first, would surface.
    expect(retryMurcottdLaunchBlock(key, 'M1')).toBe(true)
  })
})
