import type { CloudSessionServerReply } from '../cloud-session/profile-cloud-session-owner'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { cleanCloudServiceOrigin } from '../../../shared/network/cloud-service-url'
import { parseRetryAfterHeaderMs } from '../../../shared/network/retry-after-header'
import { collectAuthorizedDesktopReport } from './desktop-client-report'
import type {
  MurcottCloudCapabilities,
  MurcottCloudOrgSummary,
  MurcottProfileCloudSummary
} from '../../../shared/murcott-profiles/murcott-profiles'
import { MURCOTT_CLOUD_TEAM_SETTINGS } from '../../../shared/murcott-profiles/murcott-cloud-team-policy'
import { murcottCloudTeamPolicySchema } from '../../../shared/murcott-profiles/murcott-cloud-team-policy-schema'
import type { MurcottCloudAuthConfig } from './profile-cloud-auth-config'
import type { MurcottCloudAuthorizationCode } from './profile-cloud-pkce'
import type { MurcottCloudSession } from '../cloud-session/profile-cloud-session-store'
import type { MurcottCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'
import { readWakeToken, wakeTokenRequest } from './profile-cloud-refresh-wake-token'
import { MurcottCloudRequestError } from './profile-cloud-request-error'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'

export {
  MurcottCloudRequestError,
  isAmbiguousCloudRequestFailure
} from './profile-cloud-request-error'

type ExchangeCodeArgs = MurcottCloudAuthorizationCode & {
  localProfileId: string
  /** Asks for a wake token beside the session (the invite wake). */
  machineId?: string | null
}

type CreateCloudProfileArgs = {
  orgId?: string
  name?: string
}

type SelectOrgResponse = CloudSessionServerReply & { cloud: MurcottProfileCloudSummary }

function assertString(value: unknown, field: string): string {
  const trimmed = optionalString(value)
  if (!trimmed) {
    throw new Error(`invalid_murcott_cloud_${field}`)
  }
  return trimmed
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function assertNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`invalid_murcott_cloud_${field}`)
  }
  return value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeCapabilities(
  value: unknown,
  previous?: MurcottCloudCapabilities
): MurcottCloudCapabilities {
  if (previous && value === undefined) {
    return previous
  }
  const record = isRecord(value) ? value : {}
  const rawFlags = record.flags
  const flags: Record<string, boolean> = {}
  let validFlags = false
  if (isRecord(rawFlags)) {
    validFlags = true
    for (const [key, flag] of Object.entries(rawFlags)) {
      if (typeof flag === 'boolean') {
        flags[key] = flag
      } else if (key === MURCOTT_CLOUD_TEAM_SETTINGS) {
        validFlags = false
      }
    }
  }
  const consoleOrigin =
    typeof record.consoleOrigin === 'string'
      ? cleanCloudServiceOrigin(record.consoleOrigin, false)
      : null
  const teamPolicy =
    flags[MURCOTT_CLOUD_TEAM_SETTINGS] === true
      ? murcottCloudTeamPolicySchema.safeParse(record.teamPolicy)
      : undefined
  const receivedAt = Date.now()
  const timestamp = record.refreshedAt
  const trusted = typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0
  return {
    flags,
    receivedAt:
      trusted && previous?.refreshedAtSource === 'server' && previous.refreshedAt === timestamp
        ? previous.receivedAt
        : receivedAt,
    refreshedAt: trusted ? timestamp : receivedAt,
    refreshedAtSource:
      trusted && validFlags && teamPolicy?.success !== false ? 'server' : 'fallback',
    ...(consoleOrigin ? { consoleOrigin } : {}),
    ...(teamPolicy?.success ? { teamPolicy: teamPolicy.data } : {})
  }
}

function normalizeOrganizations(value: unknown): MurcottCloudOrgSummary[] | undefined {
  if (!Array.isArray(value)) {
    return undefined
  }
  const organizations: MurcottCloudOrgSummary[] = []
  for (const record of value) {
    if (!isRecord(record) || typeof record.orgId !== 'string' || typeof record.name !== 'string') {
      continue
    }
    const orgId = record.orgId.trim()
    const name = record.name.trim()
    if (!orgId || !name) {
      continue
    }
    organizations.push({
      orgId,
      name,
      role: typeof record.role === 'string' && record.role.trim() ? record.role.trim() : undefined
    })
  }
  return organizations
}

function normalizeCloudSummary(value: unknown): MurcottProfileCloudSummary {
  if (!value || typeof value !== 'object') {
    throw new Error('invalid_murcott_cloud_profile')
  }
  const record = value as Record<string, unknown>
  return {
    cloudProfileId: assertString(record.cloudProfileId, 'profile_id'),
    userId: assertString(record.userId, 'user_id'),
    email: assertString(record.email, 'email'),
    displayName: optionalString(record.displayName),
    activeOrgId: optionalString(record.activeOrgId),
    activeOrgName: optionalString(record.activeOrgName),
    linkedAt:
      typeof record.linkedAt === 'number' && Number.isFinite(record.linkedAt)
        ? record.linkedAt
        : Date.now()
  }
}

function normalizeSessionResponse(
  value: unknown,
  previous?: MurcottCloudCapabilities
): MurcottCloudSessionExchangeResponse {
  if (!value || typeof value !== 'object') {
    throw new Error('invalid_murcott_cloud_session')
  }
  const record = value as Record<string, unknown>
  const wakeToken = readWakeToken(record.wakeToken)
  return {
    ...(wakeToken ? { wakeToken } : {}),
    accessToken: assertString(record.accessToken, 'access_token'),
    refreshToken: assertString(record.refreshToken, 'refresh_token'),
    expiresAt: assertNumber(record.expiresAt, 'expires_at'),
    cloud: normalizeCloudSummary(record.cloud),
    organizations: normalizeOrganizations(record.organizations),
    capabilities: normalizeCapabilities(record.capabilities, previous)
  }
}

const CLOUD_REQUEST_TIMEOUT_MS = 30_000
const CLOUD_RETRY_AFTER_MAX_MS = 5 * 60_000

// Two attempts plus the replay delay must settle inside the server's 60s rotation grace.
const CLOUD_REFRESH_TIMEOUT_MS = 20_000

type PostJsonOptions = {
  accessToken?: string
  timeoutMs?: number
  reportHeaders?: Record<string, string>
}

// Proxies, CDNs and gateways answer with HTML; only the auth server's JSON carries a verdict.
async function readCloudErrorCode(response: Response): Promise<string | undefined> {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await cancelUnreadResponseBody(response)
    return undefined
  }
  try {
    const body: unknown = await response.json()
    return body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      ? body.error
      : undefined
  } catch {
    return undefined
  }
}

async function postJson<T>(url: string, body: unknown, options?: PostJsonOptions): Promise<T> {
  const response = await mainSessionFetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(options?.accessToken ? { authorization: `Bearer ${options.accessToken}` } : {}),
      ...options?.reportHeaders
    },
    body: JSON.stringify(body),
    // Redirects could leak rotating credentials; timeout bounds renderer IPC waits.
    redirect: 'error',
    signal: AbortSignal.timeout(options?.timeoutMs ?? CLOUD_REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) {
    const retryAfterMs = parseRetryAfterHeaderMs(
      response.headers.get('retry-after'),
      CLOUD_RETRY_AFTER_MAX_MS
    )
    throw new MurcottCloudRequestError(
      response.status,
      await readCloudErrorCode(response),
      retryAfterMs
    )
  }
  return (await response.json()) as T
}

export async function exchangeMurcottCloudAuthCode(
  config: MurcottCloudAuthConfig,
  args: ExchangeCodeArgs
): Promise<MurcottCloudSessionExchangeResponse> {
  return normalizeSessionResponse(
    await postJson(config.sessionEndpoint, {
      code: args.code,
      codeVerifier: args.codeVerifier,
      nonce: args.nonce,
      redirectUri: args.redirectUri,
      state: args.state,
      localProfileId: args.localProfileId,
      ...wakeTokenRequest(args.machineId)
    })
  )
}

export async function refreshMurcottCloudCapabilities(
  config: MurcottCloudAuthConfig,
  session: MurcottCloudSession
): Promise<CloudSessionServerReply> {
  const response = await postJson<{
    cloud?: unknown
    organizations?: unknown
    capabilities: unknown
  }>(config.capabilitiesEndpoint, {}, { accessToken: session.accessToken })
  return {
    cloud: response.cloud === undefined ? undefined : normalizeCloudSummary(response.cloud),
    organizations: normalizeOrganizations(response.organizations),
    capabilities: normalizeCapabilities(response.capabilities)
  }
}

export async function uploadDesktopReportAfterCapabilityRefresh(
  config: MurcottCloudAuthConfig,
  session: MurcottCloudSession,
  capabilities: MurcottCloudCapabilities
): Promise<void> {
  const reportHeaders = collectAuthorizedDesktopReport(capabilities, session.identity)
  if (reportHeaders) {
    await postJson(
      config.capabilitiesEndpoint,
      {},
      { accessToken: session.accessToken, reportHeaders }
    )
  }
}

/** `machineId` asks for a wake token beside the session (the invite wake). */
export async function refreshMurcottCloudSession(
  config: MurcottCloudAuthConfig,
  session: MurcottCloudSession,
  machineId?: string | null
): Promise<MurcottCloudSessionExchangeResponse> {
  return normalizeSessionResponse(
    await postJson(
      config.refreshEndpoint,
      { refreshToken: session.refreshToken, ...wakeTokenRequest(machineId) },
      { timeoutMs: CLOUD_REFRESH_TIMEOUT_MS }
    ),
    session.capabilities
  )
}

export async function createMurcottCloudProfile(
  config: MurcottCloudAuthConfig,
  session: MurcottCloudSession,
  args: CreateCloudProfileArgs
): Promise<MurcottCloudSessionExchangeResponse> {
  return normalizeSessionResponse(
    await postJson(
      config.profileEndpoint,
      // The refresh token proves the long-lived sign-in, not just a short-lived access token.
      { orgId: args.orgId, name: args.name, refreshToken: session.refreshToken },
      { accessToken: session.accessToken }
    )
  )
}

export async function selectMurcottCloudOrg(
  config: MurcottCloudAuthConfig,
  session: MurcottCloudSession,
  orgId: string
): Promise<SelectOrgResponse> {
  const response = await postJson<{
    cloud: unknown
    organizations?: unknown
    capabilities: unknown
  }>(config.orgEndpoint, { orgId }, { accessToken: session.accessToken })
  return {
    cloud: normalizeCloudSummary(response.cloud),
    organizations: normalizeOrganizations(response.organizations),
    capabilities: normalizeCapabilities(response.capabilities)
  }
}

export async function revokeMurcottCloudSession(
  config: MurcottCloudAuthConfig,
  session: MurcottCloudSession
): Promise<void> {
  await postJson(
    config.logoutEndpoint,
    { refreshToken: session.refreshToken },
    { accessToken: session.accessToken }
  )
}
