// A reconnect whose relaunch the slot guard refuses for good shows why at once; one that can clear
// keeps backing off.
import { describe, expect, it } from 'vitest'
import { MurcottdLaunchBlockedError } from '../../managed-server/activation/murcottd-launch-blocked'
import { UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-terminal-census'
import { retryableConnectFailure } from '../host-lifecycle/wsl-host-connect-failure'
import type { WslMurcottdConnectionStatus } from './wsl-murcottd-connection-status'
import { recoverWslMurcottd } from './wsl-murcottd-liveness-recovery'
import { WslMurcottdReconnectBackoff } from './wsl-murcottd-reconnect-backoff'

async function reconnect(error: Error) {
  const published: WslMurcottdConnectionStatus[] = []
  let attempts = 0
  await recoverWslMurcottd(
    {
      distro: 'Ubuntu',
      backoff: new WslMurcottdReconnectBackoff(() => 0),
      now: () => 0,
      current: () => true,
      wait: async () => {},
      publish: (status) => published.push(status),
      ensure: async () => {
        attempts += 1
        throw error
      },
      collectCensus: async () => UNVERIFIABLE_MURCOTTD_TERMINAL_CENSUS,
      arm: async () => {},
      readRunning: async () => ({ status: 'confirmed', distros: ['Ubuntu'] })
    },
    'murcottd-exited'
  )
  return { attempts, last: published.at(-1) }
}

describe('liveness reconnect whose relaunch the slot guard refuses', () => {
  it('stops at once on a lasting check and shows its text', async () => {
    const lasting = new MurcottdLaunchBlockedError('S2', false)
    const { attempts, last } = await reconnect(lasting)
    expect(attempts).toBe(1)
    expect(last).toMatchObject({ state: 'failed', reason: lasting.message })
    expect(lasting.message).toContain('(launch check S2)')
  })

  it('keeps backing off on a check that can clear by itself', async () => {
    const { attempts, last } = await reconnect(new MurcottdLaunchBlockedError('M2', true))
    expect(attempts).toBeGreaterThan(1)
    expect(last).toMatchObject({ state: 'failed' })
  })

  it('makes runtime calls retry only a check that can clear by itself', () => {
    const lasting = new MurcottdLaunchBlockedError('S2', false)
    expect(retryableConnectFailure('Ubuntu', lasting)).toBe(lasting)
    const clearing = new MurcottdLaunchBlockedError('M2', true)
    expect(retryableConnectFailure('Ubuntu', clearing)).not.toBe(clearing)
  })
})
