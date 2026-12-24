import type { PreloadApi } from '../../../preload/api-types'
import {
  normalizeComputerAwakeMode,
  type ComputerAwakeStatus
} from '../../../shared/app-lifecycle/computer-awake-mode'
import type { AgentStatusEntry } from '../../../shared/agent-status/contracts/agent-status-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { windowBridge, type MurcottWindowBridge } from './window-bridge'

type AwakeInputs = {
  settings: Pick<
    GlobalSettings,
    'computerAwakeMode' | 'keepComputerAwakeWhileAgentsRun'
  > | null
  agentStatusByPaneKey: ReadonlyMap<string, Pick<AgentStatusEntry, 'state'>>
}

/** A seat that waits for the person does not keep the computer up; one that works does. */
export function wantsComputerAwake({ settings, agentStatusByPaneKey }: AwakeInputs): boolean {
  const mode = normalizeComputerAwakeMode(
    settings?.computerAwakeMode,
    settings?.keepComputerAwakeWhileAgentsRun
  )
  if (mode !== 'auto') {
    return mode === 'on'
  }
  for (const { state } of agentStatusByPaneKey.values()) {
    if (state === 'working') {
      return true
    }
  }
  return false
}

const listeners = new Set<(status: ComputerAwakeStatus) => void>()
let status: ComputerAwakeStatus = { mode: 'off', active: false }

/** Follows the settings and the seats; the window holds the computer awake (shell/window/desk.mjs). */
export function installWindowAwake(
  store: {
    getState: () => AwakeInputs
    subscribe: (listener: () => void) => () => void
  },
  bridge: Pick<MurcottWindowBridge, 'keepAwake'> | null = windowBridge()
): () => void {
  if (!bridge) {
    return () => {}
  }
  let wanted: boolean | null = null
  let asked: ComputerAwakeStatus['mode'] | null = null
  let last: Pick<AwakeInputs, 'settings' | 'agentStatusByPaneKey'> | null = null
  const look = (): void => {
    const state = store.getState()
    if (
      last?.settings === state.settings &&
      last.agentStatusByPaneKey === state.agentStatusByPaneKey
    ) {
      return
    }
    last = { settings: state.settings, agentStatusByPaneKey: state.agentStatusByPaneKey }
    const mode = normalizeComputerAwakeMode(
      state.settings?.computerAwakeMode,
      state.settings?.keepComputerAwakeWhileAgentsRun
    )
    const now = wantsComputerAwake(state)
    if (now === wanted && mode === asked) {
      return
    }
    wanted = now
    asked = mode
    void bridge
      .keepAwake(now)
      .catch(() => false)
      .then((active) => {
        if (wanted !== now || asked !== mode) {
          return
        }
        status = { mode, active }
        for (const listener of listeners) {
          listener(status)
        }
      })
  }
  look()
  return store.subscribe(look)
}

/** Only where there is a window to hold the computer awake; a browser keeps the answer "not held". */
export function createWindowAwakeApi(): Pick<Partial<PreloadApi>, 'agentAwake'> {
  return windowBridge()
    ? {
        agentAwake: {
          getStatus: async () => status,
          needsScreenOn: async () => false,
          onChanged: (listener) => {
            listeners.add(listener)
            return () => listeners.delete(listener)
          }
        }
      }
    : {}
}
