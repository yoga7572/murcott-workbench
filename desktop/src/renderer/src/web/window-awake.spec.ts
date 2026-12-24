import { expect, it, vi } from 'vitest'
import { installWindowAwake, wantsComputerAwake } from './window-awake'

type Inputs = Parameters<typeof wantsComputerAwake>[0]
const seats = (...states: string[]): Inputs['agentStatusByPaneKey'] =>
  new Map(states.map((state, i) => [String(i), { state } as { state: 'working' }]))
const auto = { computerAwakeMode: 'auto', keepComputerAwakeWhileAgentsRun: true } as const
const off = { computerAwakeMode: 'off', keepComputerAwakeWhileAgentsRun: false } as const

it('is wanted while a seat works, not while it waits or is done, and never when off', () => {
  expect(wantsComputerAwake({ settings: auto, agentStatusByPaneKey: seats('working') })).toBe(true)
  expect(wantsComputerAwake({ settings: auto, agentStatusByPaneKey: seats('waiting', 'done') })).toBe(false)
  expect(wantsComputerAwake({ settings: off, agentStatusByPaneKey: seats('working') })).toBe(false)
})

it('asks the window once per change', () => {
  let state: Inputs = { settings: auto, agentStatusByPaneKey: seats() }
  let changed = (): void => {}
  const keepAwake = vi.fn(async (on: boolean) => on)
  installWindowAwake(
    {
      getState: () => state,
      subscribe: (listener) => {
        changed = listener
        return () => {}
      }
    },
    { keepAwake }
  )
  const become = (next: Partial<Inputs>): void => {
    state = { ...state, ...next }
    changed()
  }
  become({ agentStatusByPaneKey: seats('working') })
  become({ agentStatusByPaneKey: seats('working', 'working') })
  become({ agentStatusByPaneKey: seats('done', 'waiting') })
  become({ agentStatusByPaneKey: seats('working') })
  become({ settings: off })
  expect(keepAwake.mock.calls.map(([on]) => on)).toEqual([false, true, false, true, false])
})
