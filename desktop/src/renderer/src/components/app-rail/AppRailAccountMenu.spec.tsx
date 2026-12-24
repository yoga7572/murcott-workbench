import { describe, expect, it } from 'vitest'
import type { MurcottProfileCloudSummary } from '../../../../shared/murcott-profiles/murcott-profiles'
import { appRailAccount } from './AppRailAccountMenu'

const CLOUD: MurcottProfileCloudSummary = {
  cloudProfileId: 'c1',
  userId: 'u1',
  email: 'alex@example.com',
  displayName: 'Alex Chen',
  linkedAt: 1
}

describe('appRailAccount', () => {
  it('prefers the display name, then the email, then the fallback', () => {
    expect(appRailAccount(CLOUD, 'Murcott account')).toEqual({
      name: 'Alex Chen',
      email: 'alex@example.com',
      initial: 'A'
    })
    expect(appRailAccount({ ...CLOUD, displayName: '  ' }, 'Murcott account').name).toBe(
      'alex@example.com'
    )
    expect(appRailAccount(undefined, 'Murcott account')).toEqual({
      name: 'Murcott account',
      email: undefined,
      initial: 'O'
    })
  })
})
