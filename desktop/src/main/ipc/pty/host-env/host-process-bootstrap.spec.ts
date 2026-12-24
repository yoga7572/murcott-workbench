import { expect, it } from 'vitest'
import {
  claimHostMallocTunables,
  dropInheritedMurcottIdentityEnv,
  withHostProcessBootstrap
} from './host-process-bootstrap'
import { stripInheritedMurcottIdentityEnv } from './inherited-murcott-identity-env'

it('rejects copied and expired tokens before changing the host environment', () => {
  const env = {
    MURCOTT_PANE_KEY: 'pane',
    MURCOTT_HOST_MALLOC_TUNABLES: 'host',
    GLIBC_TUNABLES: 'host'
  }
  const original = { ...env }
  const expired = withHostProcessBootstrap(
    'daemon-entry',
    (host) => {
      expect(() => dropInheritedMurcottIdentityEnv({ ...host })).toThrow()
      expect(() => claimHostMallocTunables({ ...host })).toThrow()
      return host
    },
    env
  )
  expect(() => dropInheritedMurcottIdentityEnv(expired)).toThrow()
  expect(() => claimHostMallocTunables(expired)).toThrow()
  expect(env).toEqual(original)
})

it('sanitizes a fresh Windows child map and keeps standalone user shim overrides', () => {
  const env = Object.freeze({
    Murcott_Pane_Key: 'pane',
    murcott_agent_teams_team_id: 'team',
    Murcott_Agent_Teams_Shim_Bin: 'shim',
    PaTh: 'bin'
  })
  expect(stripInheritedMurcottIdentityEnv(env, 'win32')).toEqual({ PaTh: 'bin' })
  const override = { Murcott_Agent_Teams_Shim_Bin: 'mine' }
  const child = stripInheritedMurcottIdentityEnv(override, 'win32')
  expect(child).toEqual(override)
  expect(child).not.toBe(override)
  expect(stripInheritedMurcottIdentityEnv(env, 'linux')).toEqual(env)
})
