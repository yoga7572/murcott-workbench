import type { Implementation } from '../generated/acp-protocol.generated'
import type { AcpLaunchSpec } from './acp-launch-contract'

export const MURCOTT_ACP_CLIENT_INFO: Implementation = { name: 'murcott', version: '1' }

/** The identity initialize sends to a spec's agent. */
export function acpClientInfo(
  spec: Pick<AcpLaunchSpec, 'clientInfo'>,
  fallback: Implementation = MURCOTT_ACP_CLIENT_INFO
): Implementation {
  return spec.clientInfo ?? fallback
}
