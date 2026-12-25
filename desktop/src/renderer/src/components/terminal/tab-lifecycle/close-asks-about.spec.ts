import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { closeAsksAbout } from './close-asks-about'

const LEAF = '11111111-1111-4111-8111-111111111111'
const KEY = makePaneKey('tab', LEAF)

const asks = (foregroundProcess?: string) =>
  closeAsksAbout('tab', {
    ptyId: 'pty',
    verdict: 'live',
    timedOut: false,
    remote: false,
    ...(foregroundProcess ? { foregroundProcess } : {})
  })

function seat(entry: Partial<AgentStatusEntry>, seenAt = 0): void {
  const row = { paneKey: KEY, prompt: 'x', stateStartedAt: 100, updatedAt: 100, stateHistory: [], ...entry }
  vi.spyOn(useAppStore, 'getState').mockReturnValue({
    ...useAppStore.getInitialState(),
    terminalLayoutsByTabId: { tab: { root: null, ptyIdsByLeafId: { [LEAF]: 'pty' } } },
    agentStatusByPaneKey: new Map([[KEY, row]]),
    acknowledgedAgentsByPaneKey: { [KEY]: seenAt }
  } as never)
}

afterEach(() => vi.restoreAllMocks())

it('closes an ordinary program without asking', () => {
  expect(asks('sleep')).toBe(false)
  expect(asks('node')).toBe(false)
})

it('asks about a CLI typed into a shell, and about a program without a name', () => {
  expect(asks('claude')).toBe(true)
  expect(asks()).toBe(true)
})

it.each(['working', 'waiting', 'blocked'] as const)('asks while the agent is %s', (state) => {
  seat({ state }, 200)
  expect(asks('claude')).toBe(true)
})

it('asks about a finished turn until it has been seen', () => {
  seat({ state: 'done' })
  expect(asks('claude')).toBe(true)
  seat({ state: 'done' }, 200)
  expect(asks('claude')).toBe(false)
})

it('does not ask about an agent that was never given anything', () => {
  seat({ state: 'done', sessionBoundary: true })
  expect(asks('claude')).toBe(false)
})
