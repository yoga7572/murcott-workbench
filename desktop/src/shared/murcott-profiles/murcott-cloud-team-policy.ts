import { compareAppVersions, isValidAppVersion } from '../app-lifecycle/identity/app-version'
import type { MurcottCloudCapabilities } from './murcott-cloud-capabilities'
import type { MurcottProfileAuthStatus } from './murcott-profiles'

import type { MurcottCloudTeamPolicy } from './murcott-cloud-team-policy-schema'

export type { RequiredPluginRule, MurcottCloudTeamPolicy } from './murcott-cloud-team-policy-schema'

export const MURCOTT_CLOUD_TEAM_SETTINGS = 'team_settings'
export const MURCOTT_CLOUD_DESKTOP_REPORTING = 'desktop.deviceReporting'

export const MURCOTT_CLOUD_TEAM_POLICY_FLAGS = {
  mobileRelay: 'relay.use',
  bots: 'desktop.bots',
  computerUse: 'desktop.computerUse',
  browserUse: 'desktop.browserUse',
  browserCookieImport: 'browser.cookieImport',
  browserPasswordImport: 'browser.passwordImport',
  browserAgentCookieAccess: 'browser.agentCookieAccess',
  keepAwake: 'desktop.keepAwake',
  artifactSharing: 'artifacts.share',
  plugins: 'desktop.plugins',
  officialPlugins: 'plugins.official',
  communityPlugins: 'plugins.community',
  allowMemberSources: 'plugins.memberSources'
} as const

export type MurcottCloudTeamFeatureFlag =
  (typeof MURCOTT_CLOUD_TEAM_POLICY_FLAGS)[keyof typeof MURCOTT_CLOUD_TEAM_POLICY_FLAGS]

export function getGoverningTeamCapabilities(
  capabilities: MurcottCloudCapabilities | undefined
): MurcottCloudCapabilities | undefined {
  return capabilities?.flags?.[MURCOTT_CLOUD_TEAM_SETTINGS] === true &&
    capabilities.teamPolicy?.orgIds?.length
    ? capabilities
    : undefined
}

export function getDesktopReportingOrgIds(
  capabilities: MurcottCloudCapabilities | undefined
): string[] {
  if (capabilities?.flags[MURCOTT_CLOUD_DESKTOP_REPORTING] !== true) {
    return []
  }
  const policy = getGoverningTeamCapabilities(capabilities)?.teamPolicy
  return policy?.reportingOrgIds?.filter((id) => policy.orgIds.includes(id)) ?? []
}

export function isMurcottCloudTeamFeatureBlocked(
  auth: MurcottProfileAuthStatus | null,
  flag: MurcottCloudTeamFeatureFlag
): boolean {
  return getMurcottCloudTeamCapabilities(auth)?.flags[flag] === false
}

export function getMurcottCloudTeamCapabilities(
  auth: MurcottProfileAuthStatus | null
): MurcottCloudCapabilities | undefined {
  return auth?.state === 'connected' && auth.cloud
    ? getGoverningTeamCapabilities(auth.capabilities)
    : undefined
}

/**
 * Whether the client is below the team policy's minimumVersion and must take the
 * required update even when local automatic updates are Off or disableUpdates is set.
 */
export function teamRequiresMinimumUpdateFor(
  policy: Pick<MurcottCloudTeamPolicy, 'minimumVersion'> | undefined,
  currentVersion: string | null
): boolean {
  return (
    policy?.minimumVersion !== undefined &&
    currentVersion !== null &&
    isValidAppVersion(currentVersion) &&
    compareAppVersions(currentVersion, policy.minimumVersion) < 0
  )
}

/**
 * Whether the team's disableUpdates veto applies to this client. Mirrors the main
 * process's isTeamUpdatesDisabled: a client below the policy's minimumVersion must
 * still be able to check for and take the required update.
 */
export function teamDisablesUpdatesFor(
  policy: Pick<MurcottCloudTeamPolicy, 'disableUpdates' | 'minimumVersion'> | undefined,
  currentVersion: string | null
): boolean {
  if (policy?.disableUpdates !== true) {
    return false
  }
  return !teamRequiresMinimumUpdateFor(policy, currentVersion)
}

export function managesUpdates(
  policy:
    | Pick<
        MurcottCloudTeamPolicy,
        'updateChannel' | 'updateDelayDays' | 'minimumVersion' | 'disableUpdates' | 'forceUpdates'
      >
    | undefined
): boolean {
  return (
    policy?.updateChannel !== undefined ||
    policy?.updateDelayDays !== undefined ||
    policy?.minimumVersion !== undefined ||
    policy?.disableUpdates === true ||
    policy?.forceUpdates === true
  )
}
