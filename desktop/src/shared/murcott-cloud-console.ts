// The Murcott web console, where team and admin settings are managed. The desktop only links to it;
// main opens the page in the system browser through a single-use ticket URL from auth.
import type { MurcottProfileAuthStatus } from './murcott-profiles/murcott-profiles'

/** The capability auth sets for accounts that can use the web console. */
export const MURCOTT_CLOUD_CONSOLE_CAPABILITY = 'billing'

const MURCOTT_CLOUD_CONSOLE_SECTIONS = ['home'] as const
export type MurcottCloudConsoleSection = (typeof MURCOTT_CLOUD_CONSOLE_SECTIONS)[number]

export type MurcottCloudConsoleOpenArgs = { section: MurcottCloudConsoleSection }

export type MurcottCloudConsoleOpenResult =
  /** `ticketError`: a signed-in desktop's ticket failed or pointed off the allowed origins. */
  | { status: 'opened'; signedIn: boolean; ticketError?: 'failed' | 'rejected' }
  | { status: 'unconfigured' }
  | { status: 'failed'; error: string }

export function isMurcottCloudConsoleSection(value: unknown): value is MurcottCloudConsoleSection {
  return MURCOTT_CLOUD_CONSOLE_SECTIONS.some((section) => section === value)
}

/** UI only: the console re-checks access server side. */
export function isMurcottCloudConsoleAvailable(auth: MurcottProfileAuthStatus | null): boolean {
  return (
    auth?.state === 'connected' &&
    auth.capabilities?.flags[MURCOTT_CLOUD_CONSOLE_CAPABILITY] === true
  )
}
