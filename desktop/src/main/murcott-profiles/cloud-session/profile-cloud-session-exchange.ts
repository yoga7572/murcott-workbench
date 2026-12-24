import type {
  MurcottCloudCapabilities,
  MurcottCloudOrgSummary,
  MurcottProfileCloudSummary
} from '../../../shared/murcott-profiles/murcott-profiles'

export type MurcottCloudSessionExchangeResponse = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  cloud: MurcottProfileCloudSummary
  organizations?: MurcottCloudOrgSummary[]
  capabilities: MurcottCloudCapabilities
  /** From a refresh that sent this install's machine id, on an auth service that issues it. */
  wakeToken?: MurcottCloudWakeToken
}

/** Opens the invite wake socket only; refused as any other token. */
export type MurcottCloudWakeToken = { token: string; expiresAt: number }
