import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as RecoverySlotModule from '../../managed-server/activation/murcottd-recovery-slot'

const host = vi.hoisted((): { stopped: boolean; wakeError: Error | null } => ({
  stopped: true,
  wakeError: null
}))
vi.mock('../../managed-server/activation/murcottd-running-version-adoption', () => ({
  adoptRunningMurcottdVersion: async () => {
    throw host.wakeError
  }
}))
vi.mock('../../managed-server/activation/murcottd-recovery-slot', async (importOriginal) => ({
  ...(await importOriginal<typeof RecoverySlotModule>()),
  slotProvenStopped: async () => host.stopped
}))
vi.mock('../../managed-server/activation/murcottd-activation-record-store', () => ({
  readMurcottdActivationRecord: async () => record
}))

import { admitWslMurcottdUpdate } from './wsl-murcottd-update-admission'
import { MurcottdLaunchReadinessError } from '../../managed-server/activation/murcottd-active-readiness'
import { emptyMurcottdActivationRecord } from '../../managed-server/activation/murcottd-activation-record'
import {
  clearMurcottdUpdateFailedThisLaunch,
  recordMurcottdUpdateFailedThisLaunch
} from '../../managed-server/lifecycle/murcottd-managed-update-failure-memory'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

const record = {
  ...emptyMurcottdActivationRecord(),
  active: '0.1.0+old',
  activatedAt: '2026-11-01T00:00:00.000Z'
}
const failureHost = { kind: 'wsl', id: 'wsl:ubuntu' } as const

function admit() {
  return admitWslMurcottdUpdate({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked wake and stop proof never use the transport.
    slot: { host: getRemoteHostPlatform('linux-x64'), remoteHome: '/home/u' } as never,
    record,
    candidateVersion: '0.1.0+new',
    appVersion: '1.0.0',
    host: failureHost,
    intent: 'connect'
  })
}

afterEach(() => {
  clearMurcottdUpdateFailedThisLaunch(failureHost)
})

// A failed update this launch skips the update and wakes the incumbent to keep serving; it may be unstartable (#52171).
describe('admitting a skipped update whose incumbent cannot start', () => {
  const readinessFailure = new MurcottdLaunchReadinessError(
    'exited',
    'murcottd 0.1.0+old failed its readiness check: The Murcott server does not match its launcher'
  )

  it('deploys when the incumbent is proven stopped, so the update re-plans', async () => {
    recordMurcottdUpdateFailedThisLaunch(failureHost, { code: 'x', reason: 'earlier failure' })
    host.wakeError = readinessFailure
    host.stopped = true
    await expect(admit()).resolves.toMatchObject({ action: 'deploy', record })
  })

  it('still fails when the incumbent may be running', async () => {
    recordMurcottdUpdateFailedThisLaunch(failureHost, { code: 'x', reason: 'earlier failure' })
    host.wakeError = readinessFailure
    host.stopped = false
    await expect(admit()).rejects.toBe(readinessFailure)
  })
})
