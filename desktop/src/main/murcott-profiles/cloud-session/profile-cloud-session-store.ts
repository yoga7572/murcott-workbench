import { existsSync, readFileSync, rmSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { getSecretStore } from '../../../shared/secure-storage/secret-store'
import {
  MurcottCloudSessionStorageRefusedError,
  sealedStorageRefusal
} from './profile-cloud-session-sealing'
import { isUnreadableError, writeSecureJsonFile } from '../../../shared/secure-storage/secure-file'
import type {
  MurcottCloudCapabilities,
  MurcottCloudOrgSummary,
  MurcottCloudSessionPersistence
} from '../../../shared/murcott-profiles/murcott-profiles'
import { getMurcottProfileDirectory } from '../profile-storage-paths'
import { allowsPlaintextMurcottCloudSession } from '../cloud-auth/profile-cloud-auth-config'
import {
  decodeStoredMurcottCloudSession,
  sealedSessionFormat,
  type PersistedEncryptedSession,
  type PersistedPlaintextSession
} from './profile-cloud-session-codec'
import { observeActiveTeamSession } from '../cloud-auth/active-team-capabilities'
import type { MurcottCloudWakeToken } from './profile-cloud-session-exchange'

export type MurcottCloudSession = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  capabilities: MurcottCloudCapabilities
  organizations?: MurcottCloudOrgSummary[]
  /** Whose tokens these are, so a profile linked to someone else never uses them. Absent on older files. */
  identity?: MurcottCloudSessionIdentity
  /** The last refresh's wake token, kept so a launch can dial before the next refresh. */
  wakeToken?: MurcottCloudWakeToken
}

export type MurcottCloudSessionIdentity = { userId: string; cloudProfileId: string }

export type MurcottCloudSessionReadResult =
  | { status: 'found'; session: MurcottCloudSession; persistence: MurcottCloudSessionPersistence }
  | { status: 'missing'; persistence: 'none' }
  | { status: 'decrypt-failed'; persistence: 'none'; error: string }
  /** Unlike decrypt-failed, unreadable proves nothing and must not authorize replacement. */
  | { status: 'unreadable'; persistence: 'none'; error: string }

type CachedMurcottCloudSession = {
  session: MurcottCloudSession
  persistence: Exclude<MurcottCloudSessionPersistence, 'none'>
}

const memorySessions = new Map<string, CachedMurcottCloudSession>()
export const MAX_MEMORY_CLOUD_SESSIONS = 64

function rememberMemorySession(key: string, session: CachedMurcottCloudSession): void {
  memorySessions.delete(key)
  memorySessions.set(key, session)
  while (memorySessions.size > MAX_MEMORY_CLOUD_SESSIONS) {
    const oldest = memorySessions.keys().next()
    if (oldest.done || oldest.value === key) {
      break
    }
    memorySessions.delete(oldest.value)
  }
}

export function murcottCloudSessionKey(profileId: string, userDataPath: string): string {
  return `${userDataPath}\0${profileId}`
}

export function getMurcottCloudSessionPath(profileId: string, userDataPath: string): string {
  return join(getMurcottProfileDirectory(profileId, userDataPath), 'account-session.json.enc')
}

// Disk may hold spent tokens: retry unsaved rotations on reads/quit until saved or superseded.
const unsavedRotations = new Map<
  string,
  { profileId: string; userDataPath: string; session: MurcottCloudSession }
>()

function writeMurcottCloudSession(
  profileId: string,
  userDataPath: string,
  session: MurcottCloudSession,
  requireSealed = false
): MurcottCloudSessionPersistence {
  const cacheKey = murcottCloudSessionKey(profileId, userDataPath)
  const secrets = getSecretStore()
  // Checked at write time: the store can change while a remote sign-in waits on the browser.
  const refusal = requireSealed ? sealedStorageRefusal(secrets) : null
  if (refusal) {
    throw new MurcottCloudSessionStorageRefusedError(refusal)
  }
  if (secrets.isEncryptionAvailable()) {
    const encrypted: PersistedEncryptedSession = {
      version: 1,
      format: sealedSessionFormat(secrets),
      savedAt: Date.now(),
      ciphertext: secrets.encryptString(JSON.stringify(session)).toString('base64')
    }
    writeSecureJsonFile(getMurcottCloudSessionPath(profileId, userDataPath), encrypted)
    rememberMemorySession(cacheKey, { session, persistence: 'encrypted' })
    return 'encrypted'
  }

  if (allowsPlaintextMurcottCloudSession()) {
    const plaintext: PersistedPlaintextSession = {
      version: 1,
      format: 'dev-plaintext-v1',
      savedAt: Date.now(),
      session
    }
    writeSecureJsonFile(getMurcottCloudSessionPath(profileId, userDataPath), plaintext)
    rememberMemorySession(cacheKey, { session, persistence: 'dev-plaintext' })
    return 'dev-plaintext'
  }

  // Production refresh tokens must not fall back to plaintext; retain them in memory until restart.
  rememberMemorySession(cacheKey, { session, persistence: 'memory-only' })
  return 'memory-only'
}

export function saveMurcottCloudSession(
  profileId: string,
  userDataPath: string,
  session: MurcottCloudSession,
  options: { spentOnFailure?: boolean; requireSealed?: boolean } = {}
): MurcottCloudSessionPersistence {
  const key = murcottCloudSessionKey(profileId, userDataPath)
  try {
    const persistence = writeMurcottCloudSession(
      profileId,
      userDataPath,
      session,
      options.requireSealed
    )
    unsavedRotations.delete(key)
    observeActiveTeamSession(userDataPath, profileId, session)
    return persistence
  } catch (error) {
    if (!options.spentOnFailure) {
      throw error
    }
    // Losing rotated tokens would replay spent disk tokens and risk revoking the family.
    unsavedRotations.set(key, { profileId, userDataPath, session })
    observeActiveTeamSession(userDataPath, profileId, session)
    try {
      rmSync(getMurcottCloudSessionPath(profileId, userDataPath), { force: true })
    } catch {
      // A spent token left on disk costs one sign-in after restart, never a loop.
    }
    return 'memory-only'
  }
}

function retryUnsavedRotation(key: string): void {
  const unsaved = unsavedRotations.get(key)
  if (!unsaved) {
    return
  }
  try {
    writeMurcottCloudSession(unsaved.profileId, unsaved.userDataPath, unsaved.session)
    unsavedRotations.delete(key)
  } catch {
    // Retry unsaved rotation on the next read or quit flush.
  }
}

export function flushUnsavedMurcottCloudSessions(): void {
  for (const key of unsavedRotations.keys()) {
    retryUnsavedRotation(key)
  }
}

export function readMurcottCloudSession(
  profileId: string,
  userDataPath: string
): MurcottCloudSessionReadResult {
  const cacheKey = murcottCloudSessionKey(profileId, userDataPath)
  retryUnsavedRotation(cacheKey)
  const unsaved = unsavedRotations.get(cacheKey)
  if (unsaved) {
    return { status: 'found', session: unsaved.session, persistence: 'memory-only' }
  }
  const memorySession = memorySessions.get(cacheKey)
  if (memorySession) {
    memorySessions.delete(cacheKey)
    memorySessions.set(cacheKey, memorySession)
    return {
      status: 'found',
      session: memorySession.session,
      persistence: memorySession.persistence
    }
  }

  const path = getMurcottCloudSessionPath(profileId, userDataPath)
  if (!existsSync(path)) {
    return { status: 'missing', persistence: 'none' }
  }

  try {
    const result = decodeStoredMurcottCloudSession(readFileSync(path, 'utf-8'))
    if (result.status === 'found' && result.persistence !== 'none') {
      rememberMemorySession(cacheKey, { session: result.session, persistence: result.persistence })
    }
    return result
  } catch (error) {
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    if (isUnreadableError(error)) {
      return {
        status: 'unreadable',
        persistence: 'none',
        error: translate(
          'murcottProfiles.session.errors.readFailed',
          'Cannot read the saved Murcott account session: the read failed.'
        )
      }
    }
    return {
      status: 'decrypt-failed',
      persistence: 'none',
      error: translate(
        'murcottProfiles.session.errors.decryptFailed',
        'Could not decrypt saved Murcott account session.'
      )
    }
  }
}

export async function readStoredTeamPolicySession(
  profileId: string,
  userDataPath: string
): Promise<MurcottCloudSession | undefined> {
  try {
    const contents = await readFile(getMurcottCloudSessionPath(profileId, userDataPath), 'utf-8')
    const result = decodeStoredMurcottCloudSession(contents)
    return result.status === 'found' ? result.session : undefined
  } catch {
    return undefined
  }
}

export function clearMurcottCloudSession(profileId: string, userDataPath: string): void {
  const key = murcottCloudSessionKey(profileId, userDataPath)
  unsavedRotations.delete(key)
  memorySessions.delete(key)
  observeActiveTeamSession(userDataPath, profileId, undefined)
  rmSync(getMurcottCloudSessionPath(profileId, userDataPath), { force: true })
}
