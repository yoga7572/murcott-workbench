import { afterEach, describe, expect, it } from 'vitest'
import { createDefaultLocalMurcottProfile } from '../../../../shared/murcott-profiles/murcott-profiles'
import { initializeActiveTeamProfile } from '../../../murcott-profiles/cloud-auth/active-team-capabilities'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../../murcott-profiles/managed-policy/managed-policy-state'
import { isRpcMethodAllowedUnderManagedGate, managedAuthRpcFence } from './managed-auth-rpc-fence'

const META = { runtimeId: 'test-runtime' }

afterEach(() => {
  resetManagedPolicyStateForTests()
})

describe('managedAuthRpcFence', () => {
  it('blocks non-auth RPCs when device is managed and signed out, while allowing auth methods', () => {
    const profile = createDefaultLocalMurcottProfile(1)
    initializeActiveTeamProfile('/tmp/murcott-test', profile)(undefined)
    setManagedPolicyStateForTests({
      status: 'active',
      policy: {
        requireSignIn: true,
        allowedOrgIds: ['org_acme'],
        offlineGraceHours: 72,
        source: 'macos-mdm'
      }
    })

    expect(isRpcMethodAllowedUnderManagedGate('murcottAccount.signIn.start')).toBe(true)
    expect(isRpcMethodAllowedUnderManagedGate('status.get')).toBe(true)
    expect(isRpcMethodAllowedUnderManagedGate('workspace.list')).toBe(false)

    expect(
      managedAuthRpcFence({ id: '0', method: 'status.get', params: {}, authToken: 'test' }, META)
    ).toBeNull()

    expect(
      managedAuthRpcFence(
        { id: '1', method: 'murcottAccount.signIn.start', params: {}, authToken: 'test' },
        META
      )
    ).toBeNull()
    const blocked = managedAuthRpcFence(
      { id: '2', method: 'workspace.list', params: {}, authToken: 'test' },
      META
    )
    expect(blocked).toMatchObject({
      id: '2',
      ok: false,
      error: { code: 'forbidden' }
    })
  })
})
