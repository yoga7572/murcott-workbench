import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../agent-session/agent-session-wire'
import { structuredAgentSessionAgentStatus } from '../agent-session/view/structured-agent-session-agent-status'
import { botNow } from './bot-now'
import { botRowLimit, usageLimitStopText } from './bot-usage-limit-stop'
import { hostUsageLimitStops } from './host-usage-limit-stops'

const NOW = 1_000_000
const t = (_key: string, text: string, values?: Record<string, unknown>): string =>
  text.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values?.[name]))
const summary = (more: Partial<AgentSessionStatusSummary>): AgentSessionStatusSummary => ({
  sessionId: 's',
  workspaceId: 'w',
  agent: 'claude',
  status: 'idle',
  latestPrompt: 'go',
  updatedAt: 1,
  ...more
})
const leadOf = (chat: AgentSessionStatusSummary) =>
  structuredAgentSessionAgentStatus({ ...chat, status: chat.status ?? 'idle' }).mainAgent
/** What the lists count as waiting for the person, from the chat's own status. */
const needsYou = (chat: AgentSessionStatusSummary): number =>
  botNow({
    activity: { workers: [], inProgress: [], automations: [] },
    chatState: structuredAgentSessionAgentStatus({ ...chat, status: chat.status ?? 'idle' }).state
  }).needsYou

it('a chat held on its usage limit is a stop of its own, and nothing that waits for the person', () => {
  let current = summary({ usageLimitStop: { resetsAt: null } })
  const listeners = new Set<() => void>()
  const stops = hostUsageLimitStops({
    getSnapshot: () => new Map([['s', current]]),
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  stops.subscribe(() => {})
  const change = (more: Partial<AgentSessionStatusSummary>): void => {
    current = summary(more)
    listeners.forEach((listener) => listener())
  }

  const [stop] = stops.stopsAt(NOW)
  expect(stop).toMatchObject({ at: null, auto: false, sessionId: 's' })
  expect(usageLimitStopText(t, stop)).toBe('Usage limit reached')
  expect(botRowLimit(stop, null, false, 's', t)).not.toBeNull()
  expect(leadOf(current).outcome).toBeUndefined()
  expect(needsYou(current)).toBe(0)
  // The same count does see a chat that waits for the person, and the lead one that failed.
  expect(needsYou(summary({ status: 'attention' }))).toBe(1)
  expect(leadOf(summary({ turnOutcome: 'failure' })).outcome).toBe('failure')

  change({ usageLimitStop: { resetsAt: NOW + 5000 } })
  expect(stops.stopsAt(NOW)[0]?.at).toBe(NOW + 5000)
  expect(stops.stopsAt(NOW + 5000)).toEqual([])
  change({ turnOutcome: 'failure' })
  expect(stops.stopsAt(NOW)).toEqual([])
})
