// @murcott-isolated-worker -- vi.mock stands in for the deploy's hold, recovery, install and update steps.
// #72806 QA: an update deferred over an incumbent the slot guard refused keeps that refusal, so the
// deferred connect's error carries it and liveness holds instead of relaunching.
import { expect, it, vi } from 'vitest'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import type { WslDistroHolder } from '../discovery/wsl-distro-holder-types'
import { MurcottdLaunchBlockedError } from '../../managed-server/activation/murcottd-launch-blocked'
import { UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { deployAndLaunchWslMurcottd } from './wsl-murcottd-deploy'

vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => '1.0.0', getPath: () => '/tmp' })
}))
vi.mock('./wsl-murcottd-held-context', () => ({
  holdWslDistroWithContext: async () => ({
    context: { activationRecord: { active: '0.1.0+old' }, serverTarget: {} },
    connectState: null,
    launchIdentity: { holder: 'adopted', linuxUser: null, defaultLinuxUser: null }
  })
}))
vi.mock('../../managed-server/lifecycle/murcottd-managed-runtime-context', async (original) => ({
  ...(await original<object>()),
  managedMurcottdSlot: () => ({})
}))
vi.mock('./wsl-murcottd-connect-state-snapshot', () => ({
  wslMurcottdConnectStateHints: () => ({ instanceLock: () => undefined, deployPreRead: () => ({}) })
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
  readLocalFullVersion: () => '0.1.0+new'
}))
vi.mock('../../persistence/moving-wsl-projects/orchestration/wsl-move-running-moves', () => ({
  isWslMoveUnderwayOnHost: () => false
}))
vi.mock('./wsl-murcottd-one-fence-deploy', () => ({
  deployWslMurcottdWithOneFence: async () => ({
    deployed: {
      outcome: 'installed-not-activated',
      code: 'murcottd_update_terminal_census_unavailable',
      reason: 'deferred',
      fullVersion: '0.1.0+new'
    },
    woken: false
  })
}))
vi.mock('./wsl-murcottd-failed-install-removal', () => ({
  removeFailedFreshWslMurcottdInstall: async () => {}
}))
vi.mock('./wsl-murcottd-update-admission', () => ({
  admitWslMurcottdLaunch: async (args: { record: object }) => args.record,
  readRestoredWslMurcottdRecord: async () => null,
  recordWslMurcottdUpdateFailure: () => {},
  wslMurcottdDeferralFailure: () => null,
  wslMurcottdDeployPolicy: () => ({}),
  wslMurcottdDeferredUpdate: async () => ({
    candidateVersion: '0.1.0+new',
    code: 'murcottd_update_terminal_census_unavailable',
    reason: 'deferred',
    forceable: true
  })
}))

it('carries the refused incumbent onto the deferred launch', async () => {
  const s2 = new MurcottdLaunchBlockedError('S2', false)
  const launch = await deployAndLaunchWslMurcottd('Ubuntu', {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked steps never use the holder or transport.
    holder: {} as WslDistroHolder,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
    createTransport: () => ({}) as MurcottdHostTransport,
    readRegistryId: async () => null,
    readIncumbent: async () => ({
      census: UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
      readiness: null,
      recount: async () => UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
      releaseAdmission: async () => {},
      launchBlocked: s2
    })
  })
  expect(launch).toMatchObject({ outcome: 'deferred', launchBlocked: s2 })
})
