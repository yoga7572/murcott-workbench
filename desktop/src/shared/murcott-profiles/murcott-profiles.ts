import './constants'
import { MURCOTT_BROWSER_PARTITION } from '../browser/browser-session-partition'
import type { ExecutionHostId } from '../execution-host/execution-host'
import type { HostCopyCode } from '../host-copy/host-copy'
import type { MurcottCloudCapabilities } from './murcott-cloud-capabilities'
import type { MurcottManagedAuthGateState } from './murcott-managed-policy'

export const MURCOTT_PROFILE_INDEX_SCHEMA_VERSION = 1
export const DEFAULT_LOCAL_MURCOTT_PROFILE_ID = 'local-default'
export const DEFAULT_LOCAL_MURCOTT_PROFILE_NAME = 'Personal'
export {
  MURCOTT_PROFILE_AUTH_STATUS_CHANGED_CHANNEL,
  MURCOTT_PROFILE_SIGN_IN_PROGRESS_CHANGED_CHANNEL
} from './murcott-profile-channels'
const LEGACY_MURCOTT_BROWSER_SESSION_PARTITION_PREFIX = 'persist:murcott-browser-session-'

export type MurcottProfileAvatar = {
  kind: 'initials'
  initials: string
  color: 'neutral'
}

export type MurcottProfileKind = 'local' | 'cloud-linked'

export type MurcottProfileCloudSummary = {
  cloudProfileId: string
  userId: string
  email: string
  displayName?: string
  activeOrgId?: string
  activeOrgName?: string
  linkedAt: number
  lastAgentCliLock?: {
    profileId: string
    userId: string
    cloudProfileId: string
    mode: 'not_governed' | 'member' | 'off' | 'remind' | 'auto' | 'unknown'
  }
  /** Persisted when a revoked/rejected session is cleared; cleared on sign-in or explicit sign-out. */
  unexpectedSignoutEventId?: string
}

export type MurcottCloudOrgSummary = {
  orgId: string
  name: string
  role?: string
}

export type {
  MurcottCloudCapabilities,
  MurcottCloudCapabilityFlags
} from './murcott-cloud-capabilities'

export type MurcottCloudSessionPersistence = 'none' | 'encrypted' | 'memory-only' | 'dev-plaintext'

export type MurcottProfileAuthState = 'local' | 'unconfigured' | 'connected' | 'reconnect-required'

export type MurcottProfileAuthStatus = {
  activeProfileId: string
  configured: boolean
  /** Configured Murcott Cloud sign-in origin (e.g. production or staging), when cloud auth is configured. */
  signInOrigin?: string
  state: MurcottProfileAuthState
  persistence: MurcottCloudSessionPersistence
  cloud?: MurcottProfileCloudSummary
  organizations?: MurcottCloudOrgSummary[]
  capabilities?: MurcottCloudCapabilities
  managedGate?: MurcottManagedAuthGateState
  credentialError?: string
  setupMessage?: string
}

export type MurcottProfileSummary = {
  id: string
  name: string
  avatar: MurcottProfileAvatar
  kind: MurcottProfileKind
  createdAt: number
  updatedAt: number
  lastOpenedAt: number
  cloud?: MurcottProfileCloudSummary
}

export type MurcottProfileIndex = {
  schemaVersion: number
  activeProfileId: string
  profiles: MurcottProfileSummary[]
}

export type MurcottProfileListState = {
  activeProfileId: string
  profiles: MurcottProfileSummary[]
}

export type MurcottProfileListResult = MurcottProfileListState & {
  // Gate the multi-profile switcher; default builds use one-profile account menus.
  multiProfileUi: boolean
}

export type CreateLocalMurcottProfileArgs = {
  name?: string
}

export type CreateLocalMurcottProfileResult = MurcottProfileListState & {
  profile: MurcottProfileSummary
}

export type CreateCloudLinkedMurcottProfileArgs = {
  orgId?: string
  name?: string
}

export type SwitchMurcottProfileArgs = {
  profileId: string
}

/** A committed switch or move always quits; relaunch-failed means the user must reopen Murcott. */
export type MurcottProfileAppExit = 'relaunching' | 'relaunch-failed'

export type SwitchMurcottProfileResult = {
  status: 'already-active' | MurcottProfileAppExit
}

export type TransferMurcottProfileProjectMode = 'move' | 'copy'

export type TransferMurcottProfileProjectArgs = {
  sourceProfileId: string
  targetProfileId: string
  repoId: string
  mode: TransferMurcottProfileProjectMode
}

export type FindMurcottProfileProjectsByPathArgs = {
  path: string
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
  excludeProfileId?: string | null
}

export type MurcottProfileProjectPresence = {
  profileId: string
  profileName: string
  profileKind: MurcottProfileKind
  repoId: string
  repoName: string
}

export type FindMurcottProfileProjectsByPathResult = {
  projects: MurcottProfileProjectPresence[]
}

export type TransferMurcottProfileProjectResult =
  | {
      status: 'transferred'
      mode: TransferMurcottProfileProjectMode
      sourceProfileId: string
      targetProfileId: string
      sourceRepoId: string
      targetRepoId: string
      targetProjectId: string | null
      appExit?: MurcottProfileAppExit
    }
  | {
      status: 'duplicate-target'
      sourceProfileId: string
      targetProfileId: string
      sourceRepoId: string
      duplicateRepoId: string
    }

/** A sign-in in flight; `link` is set only while the browser has not answered yet. */
export type MurcottCloudSignInProgress = { link: string | null }

export type ConnectCurrentMurcottProfileResult =
  | {
      status: 'connected'
      auth: MurcottProfileAuthStatus
      activeProfileId: string
      profiles: MurcottProfileSummary[]
    }
  | {
      status: 'unconfigured'
      auth: MurcottProfileAuthStatus
    }
  | {
      status: 'cancelled'
      auth: MurcottProfileAuthStatus
    }
  | {
      status: 'timed-out'
      auth: MurcottProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: MurcottProfileAuthStatus
      error: string
      /** A HOST_COPY code for `error`, so a client can show it in its own language. */
      errorCode?: HostCopyCode
      errorParams?: Record<string, string>
    }

export type CreateCloudLinkedMurcottProfileResult =
  | {
      status: 'created'
      auth: MurcottProfileAuthStatus
      activeProfileId: string
      profiles: MurcottProfileSummary[]
      profile: MurcottProfileSummary
    }
  | {
      status: 'unconfigured' | 'reconnect-required'
      auth: MurcottProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: MurcottProfileAuthStatus
      error: string
    }

export type SignOutCurrentMurcottProfileResult = {
  status: 'signed-out'
  auth: MurcottProfileAuthStatus
  activeProfileId: string
  profiles: MurcottProfileSummary[]
}

export type SelectMurcottProfileOrgArgs = {
  orgId: string
}

export type SelectMurcottProfileOrgResult =
  | {
      status: 'selected'
      auth: MurcottProfileAuthStatus
      activeProfileId: string
      profiles: MurcottProfileSummary[]
    }
  | {
      status: 'unconfigured' | 'reconnect-required'
      auth: MurcottProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: MurcottProfileAuthStatus
      error: string
    }

export type RefreshCurrentMurcottProfileAuthResult =
  | {
      status: 'refreshed'
      auth: MurcottProfileAuthStatus
      activeProfileId: string
      profiles: MurcottProfileSummary[]
    }
  | {
      status: 'local' | 'unconfigured' | 'reconnect-required'
      auth: MurcottProfileAuthStatus
    }
  | {
      status: 'failed'
      auth: MurcottProfileAuthStatus
      error: string
    }

export function createDefaultLocalMurcottProfile(now: number): MurcottProfileSummary {
  return {
    id: DEFAULT_LOCAL_MURCOTT_PROFILE_ID,
    name: DEFAULT_LOCAL_MURCOTT_PROFILE_NAME,
    avatar: { kind: 'initials', initials: 'P', color: 'neutral' },
    kind: 'local',
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now
  }
}

function profilePartitionHash(value: string): string {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function getMurcottProfileBrowserPartitionSegment(profileId: string): string {
  const safe = profileId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48) || 'profile'
  return `${safe}-${profilePartitionHash(profileId)}`
}

export function getMurcottProfileBrowserDefaultPartition(profileId: string): string {
  if (profileId === DEFAULT_LOCAL_MURCOTT_PROFILE_ID) {
    return MURCOTT_BROWSER_PARTITION
  }
  return `persist:murcott-profile-${getMurcottProfileBrowserPartitionSegment(profileId)}-browser-default`
}

export function getMurcottProfileBrowserSessionPartition(
  profileId: string,
  browserSessionProfileId: string
): string {
  if (profileId === DEFAULT_LOCAL_MURCOTT_PROFILE_ID) {
    return `${LEGACY_MURCOTT_BROWSER_SESSION_PARTITION_PREFIX}${browserSessionProfileId}`
  }
  return `persist:murcott-profile-${getMurcottProfileBrowserPartitionSegment(
    profileId
  )}-browser-session-${browserSessionProfileId}`
}
