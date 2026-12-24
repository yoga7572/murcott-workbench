// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { MurcottProfileAuthStatus } from '../../../../../../shared/murcott-profiles/murcott-profiles'
import { MurcottAccountSettingsPane } from './MurcottAccountSettingsPane'

const SIGNED_IN_AUTH: MurcottProfileAuthStatus = {
  activeProfileId: 'local-default',
  configured: true,
  state: 'connected',
  persistence: 'encrypted',
  cloud: {
    cloudProfileId: 'cloud-1',
    userId: 'user-1',
    email: 'pat@example.com',
    displayName: 'Pat Rivera',
    linkedAt: 1
  }
}

beforeEach(() => {
  vi.stubGlobal('api', {
    murcottProfiles: {
      authStatus: vi.fn().mockResolvedValue(SIGNED_IN_AUTH)
    }
  })
  useAppStore.setState({
    murcottProfileAuthStatus: SIGNED_IN_AUTH,
    murcottProfileAuthStatusError: null
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState({ murcottProfileAuthStatus: null, murcottProfileAuthStatusError: null })
  vi.unstubAllGlobals()
})

describe('MurcottAccountSettingsPane', () => {
  it('shows the signed-in account details and sign-out button without a Connected pill', async () => {
    render(<MurcottAccountSettingsPane />)

    expect(await screen.findByText('Pat Rivera')).toBeTruthy()
    expect(screen.getByText('pat@example.com')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy()
    expect(screen.queryByText('Connected')).toBeNull()
  })
})
