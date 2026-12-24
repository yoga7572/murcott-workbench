import { describe, expect, it, vi } from 'vitest'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import type { MurcottdHostTransport } from '../../managed-server/install/murcottd-host-transport'
import { WslMurcottdConnectionManager } from './wsl-murcottd-connection'
import type { WslMurcottdConnectionStatus } from './wsl-murcottd-connection-status'
import { wslMurcottdDeferredUpdate } from './wsl-murcottd-update-admission'

// A dead incumbent with a live attachable daemon (#52171 QA variant 3), as its census reads it.
const stopped: MurcottdTerminalCensus = {
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null,
  inProcessSessions: 0,
  incumbentStopped: true
}

// The deploy's deferral reaches the row as a failed connect's status; every row hint must survive.
describe('a stopped-server deferral on a plain connect', () => {
  it('publishes incumbentStopped and the incumbent pin to the host row', async () => {
    const deferredUpdate = await wslMurcottdDeferredUpdate(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slot is read only for a policy refusal.
      {} as never,
      {
        code: 'murcottd_update_terminal_census_unavailable',
        reason: 'murcottd v1 is not running and could not be started',
        fullVersion: 'v2',
        forceable: true
      },
      '1.0.0',
      { version: 'v1', census: stopped }
    )
    const published: WslMurcottdConnectionStatus[] = []
    const manager = new WslMurcottdConnectionManager({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stubbed deploy never uses the transport.
      createTransport: () => ({}) as MurcottdHostTransport,
      deployAndLaunch: async (distro) => ({ outcome: 'deferred', distro, ...deferredUpdate }),
      onChange: vi.fn((_distro, _connection, status: WslMurcottdConnectionStatus) => {
        published.push(status)
      })
    })
    await expect(manager.ensure('Ubuntu')).rejects.toThrow()
    const failed = published.find((status) => status.state === 'failed')
    expect(failed?.state === 'failed' ? failed.deferredUpdate : undefined).toMatchObject({
      code: 'murcottd_update_terminal_census_unavailable',
      forceable: true,
      incumbentVersion: 'v1',
      incumbentStopped: true
    })
  })
})
