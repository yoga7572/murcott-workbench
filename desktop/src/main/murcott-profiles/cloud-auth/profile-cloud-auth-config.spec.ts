import { afterEach, describe, expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  allowsPlaintextMurcottCloudSession,
  getMurcottCloudAuthConfig,
  getMurcottPushGatewayUrl,
  isMurcottCloudDevAuthEnabled
} from './profile-cloud-auth-config'

const DEV_OVERRIDES = {
  MURCOTT_CLOUD_API_URL: 'http://127.0.0.1:8787',
  MURCOTT_CLOUD_CLIENT_ID: 'local-client',
  MURCOTT_CLOUD_DEV_AUTH: '1',
  MURCOTT_CLOUD_ALLOW_PLAINTEXT_SESSION: '1'
}

describe('Murcott cloud auth config read from the installed app environment', () => {
  afterEach(() => installFakeAppEnvironment())

  it('refuses dev auth, plaintext sessions and HTTP endpoints in a packaged host', () => {
    installFakeAppEnvironment({ isPackaged: () => true })

    expect(isMurcottCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(false)
    expect(allowsPlaintextMurcottCloudSession(DEV_OVERRIDES)).toBe(false)
    expect(getMurcottCloudAuthConfig(DEV_OVERRIDES)).toEqual({
      configured: false,
      setupMessage: 'Murcott Cloud sign-in is not configured for this build.'
    })
    expect(getMurcottPushGatewayUrl({ MURCOTT_PUSH_GATEWAY_URL: 'http://127.0.0.1:9000' })).toBe(
      'https://push.murcott.invalid'
    )
    expect(getMurcottCloudAuthConfig({})).toMatchObject({
      configured: true,
      config: { apiBaseUrl: 'https://login.murcott.invalid', clientId: 'murcott-desktop' }
    })
  })

  it('allows the dev overrides in an unpackaged host', () => {
    installFakeAppEnvironment({ isPackaged: () => false })

    expect(isMurcottCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(true)
    expect(allowsPlaintextMurcottCloudSession(DEV_OVERRIDES)).toBe(true)
    expect(getMurcottCloudAuthConfig(DEV_OVERRIDES)).toMatchObject({
      configured: true,
      config: { apiBaseUrl: 'http://127.0.0.1:8787', clientId: 'local-client' }
    })
    expect(getMurcottCloudAuthConfig({})).toMatchObject({ configured: false })
  })

  it('ignores MURCOTT_CLOUD_* env overrides in a packaged managed host', () => {
    installFakeAppEnvironment({ isPackaged: () => true })

    expect(
      getMurcottCloudAuthConfig(
        {
          MURCOTT_CLOUD_API_URL: 'https://spoofed.example.com',
          MURCOTT_CLOUD_CLIENT_ID: 'spoofed-client'
        },
        true,
        true
      )
    ).toMatchObject({
      configured: true,
      config: {
        apiBaseUrl: 'https://login.murcott.invalid',
        authorizeEndpoint: 'https://login.murcott.invalid/v1/desktop/auth/authorize',
        clientId: 'murcott-desktop'
      }
    })
  })

  it('reads as unpackaged when no app environment is installed, as a bare Node import did', () => {
    // Test setup installs a fake environment, and there is no uninstall API.
    Reflect.deleteProperty(globalThis, Symbol.for('murcott.host.appEnvironment'))
    expect(hasAppEnvironment()).toBe(false)

    expect(isMurcottCloudDevAuthEnabled(DEV_OVERRIDES)).toBe(true)
    expect(getMurcottCloudAuthConfig({})).toMatchObject({ configured: false })
  })
})
