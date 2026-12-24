import { expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../shared/agent-session/agent-session-wire'
import {
  type BotItemUsageLimitDeps,
  type BotItemUsageLimitStore,
  BotItemUsageLimitWaits
} from './bot-item-usage-limit-wait'
import { botItemUsageLimitWaitText, type BotUsageLimitCut } from './bot-item-usage-limit-wait-text'

const NOW = Date.UTC(2026, 11, 24, 12)
const HOUR = 3_600_000

/** One In progress item with a live worker per session; `note` is what it waits on. */
function setup(...sessions: string[]) {
  const item = { uid: 'item', status: 'working', version: 1 }
  let note: string | null = null
  const store = {
    workingDispatchItemUids: async () => ['item'],
    usageLimitWaitUids: async () => (note === null ? [] : ['item']),
    viewRows: async () => ({
      items: [item],
      links: { item: sessions.map((ref) => ({ kind: 'dispatch', ref })) },
      waits: { item: { data: { note } } }
    }),
    usageLimitWait: async (_uid: string, text: string | null) => {
      note = text
      item.status = text === null ? 'working' : 'waiting'
      return item
    }
  } as unknown as BotItemUsageLimitStore
  const join = {
    readLinkedWorkers: async () => new Map(),
    linkView: () => ({ kind: 'dispatch', state: 'working' })
  } as unknown as BotItemUsageLimitDeps['join']
  const waits = new BotItemUsageLimitWaits({
    store: () => store,
    join,
    sessionOf: (id) => id,
    root: (id) => id,
    changed: () => {}
  })
  return { waits, note: () => note }
}
const stopped = (sessionId: string, resetsAt: number | null): AgentSessionStatusSummary => ({
  sessionId,
  workspaceId: 'w',
  agent: 'claude',
  status: 'idle',
  latestPrompt: '',
  updatedAt: NOW,
  usageLimitStop: { resetsAt }
})

it('a stop with no time says only that the limit is used up, and holds until its session goes on', async () => {
  const { waits, note } = setup('a')
  waits.saw({ type: 'snapshot', sessions: [stopped('a', null)] }, NOW)
  await waits.settled()
  expect(note()).toBe('Claude usage limit reached')
  waits.tick(NOW + 48 * HOUR)
  await waits.settled()
  expect(note()).toBe('Claude usage limit reached')
  const { usageLimitStop: _stop, ...going } = stopped('a', null)
  waits.saw({ type: 'status', session: going }, NOW + 49 * HOUR)
  await waits.settled()
  expect(note()).toBeNull()
})

it('a stop with no time is never the soonest, wherever it stands', () => {
  const cuts = new Map<string, BotUsageLimitCut>([
    ['a', { agent: 'claude', at: null, auto: false }],
    ['b', { agent: 'codex', at: NOW + HOUR, auto: false }]
  ])
  for (const sessions of [
    ['a', 'b'],
    ['b', 'a']
  ]) {
    expect(botItemUsageLimitWaitText(sessions, cuts, 'en-US')).toMatch(/^Codex usage resets Dec /)
  }
})
