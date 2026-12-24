import { describe, expect, it } from 'vitest'
import type { MurcottdTerminalCensus } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { emptyMurcottdActivationRecord } from '../activation/murcottd-activation-record'
import { CURRENT_MURCOTTD_DAEMON_PROTOCOL } from '../activation/murcottd-daemon-protocol-crossing'
import { planMurcottdUpdate } from '../activation/murcottd-update-plan'
import { managedMurcottdUpdateForce } from './murcottd-managed-update-decision'

// What a released murcottd answers when its daemon never started: no session or in-process count.
const OLDER_SERVER_UNCOUNTED: MurcottdTerminalCensus = {
  liveSessions: null,
  startedSinceActivation: null,
  daemonProtocolVersion: null,
  answered: true
}

function planWith(force: ReturnType<typeof managedMurcottdUpdateForce>) {
  return planMurcottdUpdate({
    record: { ...emptyMurcottdActivationRecord(), active: 'v1' },
    candidateVersion: 'v2',
    census: OLDER_SERVER_UNCOUNTED,
    candidateDaemonProtocol: CURRENT_MURCOTTD_DAEMON_PROTOCOL,
    // The candidate proved no daemon alive: the only terminals left run inside murcottd.
    hostDaemonProtocols: [],
    force
  })
}

describe('managedMurcottdUpdateForce', () => {
  it('keeps a bare force (CLI --force) deferring over an uncounted census', () => {
    const force = managedMurcottdUpdateForce({ force: true })
    expect(force).toBe('live-terminals')
    expect(planWith(force)).toMatchObject({ action: 'defer', forceable: true })
  })

  it('lets a confirmed force (CLI --force --yes) pass once no daemon is alive', () => {
    const force = managedMurcottdUpdateForce({ force: true, endInProcessTerminals: true })
    expect(force).toBe(true)
    expect(planWith(force)).toMatchObject({ action: 'proceed', preservesLiveDaemon: false })
  })

  it('ignores the confirmation without force', () => {
    expect(managedMurcottdUpdateForce({ force: false, endInProcessTerminals: true })).toBe(false)
    expect(managedMurcottdUpdateForce({ endInProcessTerminals: true })).toBeUndefined()
  })

  it('keeps the desktop Update anyway levels', () => {
    expect(
      managedMurcottdUpdateForce({
        force: true,
        pastLiveTerminals: { incumbentVersion: 'v1', uncounted: true }
      })
    ).toBe(true)
    expect(managedMurcottdUpdateForce({ pastLiveTerminals: { incumbentVersion: 'v1' } })).toBe(
      'live-terminals'
    )
  })
})
