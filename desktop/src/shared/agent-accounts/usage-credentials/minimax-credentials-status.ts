import type { SecretAtRestProtection } from '../../secure-storage/secret-at-rest-protection'

export type MiniMaxCredentialsStatus = {
  configured: boolean
  cookieConfigured: boolean
  apiKeyConfigured: boolean
  /** How each stored credential sits on disk, so Settings can warn when it is unsealed. */
  cookieProtection: SecretAtRestProtection | null
  apiKeyProtection: SecretAtRestProtection | null
  /** False on a host without the desktop's cookie jar (murcottd); older hosts omit it. */
  sessionCookieSupported?: boolean
  /** Set when the saved file cannot be used here; 'sealed-elsewhere' means the other Murcott app
   *  on that machine (desktop vs murcottd) saved it. */
  cookieUnreadable?: 'sealed-elsewhere' | 'unreadable'
  apiKeyUnreadable?: 'sealed-elsewhere' | 'unreadable'
}
