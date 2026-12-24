import { agentCliPolicyModeSchema } from '../../../shared/murcott-profiles/murcott-cloud-team-policy-schema'
import { getSecretStore, type SecretStore } from '../../../shared/secure-storage/secret-store'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { allowsPlaintextMurcottCloudSession } from '../cloud-auth/profile-cloud-auth-config'
import type {
  MurcottCloudSession,
  MurcottCloudSessionReadResult
} from './profile-cloud-session-store'
import type { MurcottCloudOrgSummary } from '../../../shared/murcott-profiles/murcott-profiles'

// murcottd's host-key seal gets its own tag so a data folder shared with a desktop fails clearly, not as a decrypt error.
type SealedSessionFormat = 'electron-safe-storage-v1' | 'murcottd-host-key-v1'

export function sealedSessionFormat(secrets: SecretStore): SealedSessionFormat {
  return secrets.describeSealing?.().kind === 'host-key'
    ? 'murcottd-host-key-v1'
    : 'electron-safe-storage-v1'
}

export type PersistedEncryptedSession = {
  version: 1
  format: SealedSessionFormat
  savedAt: number
  ciphertext: string
}

export type PersistedPlaintextSession = {
  version: 1
  format: 'dev-plaintext-v1'
  savedAt: number
  session: MurcottCloudSession
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMurcottCloudSession(value: unknown): value is MurcottCloudSession {
  if (!isObject(value) || !isObject(value.capabilities) || !isObject(value.capabilities.flags)) {
    return false
  }
  if (value.organizations !== undefined && !isMurcottCloudOrganizations(value.organizations)) {
    return false
  }
  if (
    value.identity !== undefined &&
    !(
      isObject(value.identity) &&
      typeof value.identity.userId === 'string' &&
      typeof value.identity.cloudProfileId === 'string'
    )
  ) {
    return false
  }
  const caps = value.capabilities
  if (
    typeof caps.receivedAt !== 'number' ||
    !Number.isFinite(caps.receivedAt) ||
    caps.receivedAt <= 0
  ) {
    delete caps.receivedAt
  }
  if (
    caps.refreshedAtSource !== 'server' ||
    !caps.receivedAt ||
    typeof caps.refreshedAt !== 'number' ||
    caps.refreshedAt <= 0
  ) {
    caps.refreshedAtSource = 'fallback'
  }
  if (isObject(caps.teamPolicy) && 'agentCliUpdateMode' in caps.teamPolicy) {
    caps.teamPolicy.agentCliUpdateMode = agentCliPolicyModeSchema.parse(
      caps.teamPolicy.agentCliUpdateMode
    )
  }
  return (
    typeof value.accessToken === 'string' &&
    value.accessToken.length > 0 &&
    typeof value.refreshToken === 'string' &&
    value.refreshToken.length > 0 &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt) &&
    typeof value.capabilities.refreshedAt === 'number' &&
    Number.isFinite(value.capabilities.refreshedAt)
  )
}

function isMurcottCloudOrganizations(value: unknown): value is MurcottCloudOrgSummary[] {
  if (!Array.isArray(value)) {
    return false
  }
  return value.every((organization) => {
    if (!isObject(organization)) {
      return false
    }
    return (
      typeof organization.orgId === 'string' &&
      organization.orgId.length > 0 &&
      typeof organization.name === 'string' &&
      organization.name.length > 0 &&
      (organization.role === undefined || typeof organization.role === 'string')
    )
  })
}

export function decodeStoredMurcottCloudSession(contents: string): MurcottCloudSessionReadResult {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const parsed: unknown = JSON.parse(contents)
  if (!isObject(parsed) || parsed.version !== 1) {
    return {
      status: 'decrypt-failed',
      persistence: 'none',
      error: translate(
        'murcottProfiles.session.errors.unsupportedFormat',
        'Unsupported session format.'
      )
    }
  }
  if (parsed.format === 'electron-safe-storage-v1' || parsed.format === 'murcottd-host-key-v1') {
    const secrets = getSecretStore()
    if (parsed.format !== sealedSessionFormat(secrets)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error:
          parsed.format === 'murcottd-host-key-v1'
            ? translate(
                'murcottProfiles.session.errors.savedByHeadlessServer',
                "This Murcott account sign-in was saved by Murcott's headless server. Sign in again here."
              )
            : translate(
                'murcottProfiles.session.errors.savedByDesktopApp',
                'This Murcott account sign-in was saved by the Murcott app. Sign in again on this server.'
              )
      }
    }
    if (!secrets.isEncryptionAvailable()) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'murcottProfiles.session.errors.osEncryptionUnavailable',
          'OS-backed encryption is unavailable.'
        )
      }
    }
    if (typeof parsed.ciphertext !== 'string') {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'murcottProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    const decrypted = secrets.decryptString(Buffer.from(parsed.ciphertext, 'base64'))
    const session: unknown = JSON.parse(decrypted)
    if (!isMurcottCloudSession(session)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'murcottProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    return { status: 'found', session, persistence: 'encrypted' }
  }
  if (parsed.format === 'dev-plaintext-v1' && allowsPlaintextMurcottCloudSession()) {
    if (!isMurcottCloudSession(parsed.session)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'murcottProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    return { status: 'found', session: parsed.session, persistence: 'dev-plaintext' }
  }
  return {
    status: 'decrypt-failed',
    persistence: 'none',
    error: translate('murcottProfiles.session.errors.unsafeFormat', 'Unsafe session format.')
  }
}
