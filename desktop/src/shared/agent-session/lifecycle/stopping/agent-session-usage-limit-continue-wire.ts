import type { AntigravityChatAuthConfig } from '../../../agent-accounts/antigravity/antigravity-chat-auth-config'

/** A usage-limited chat's automatic continue, as the host publishes it on the status summary. */
export type AgentSessionUsageLimitContinue = {
  turnItemId: string
  resetsAt: number
  /** When Murcott continues instead of `resetsAt`: later while the account still shows spent,
   *  earlier once the chat would continue on another account. Absent: `resetsAt`. */
  continueAt?: number
  /** Projected earliest reset among other cooling-down accounts when automatic switching is on;
   *  updates the scheduled auto-continue time without advancing manual Continue. */
  switchResetAt?: number
  /** The account the chat moved to, itself out of quota until `continueAt`; absent from older
   *  hosts and when the chat moved to an account with room; '' when that account has no name. */
  limitedAccount?: string
  /** The sign-in method `limitedAccount` names, so a client can say it in its own language; absent
   *  from older hosts and when the account has a name of its own. */
  limitedAccountMethod?: AntigravityChatAuthConfig['method']
  state: 'scheduled' | 'cancelled' | 'failed' | 'off'
}

/** What a chat's status says of a usage limit that ended its last turn. */
export type AgentSessionUsageLimitFields = {
  usageLimitContinue?: AgentSessionUsageLimitContinue
  /** The host waits for the person and continues nothing by itself. `resetsAt` is null where the CLI
   *  did not say when the limit resets. Older hosts omit it. */
  usageLimitStop?: { resetsAt: number | null }
}
