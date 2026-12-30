import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { windowBridge } from '@/web/window-bridge'
import {
  captureWorkspaceSelection,
  restoreWorkspaceSelection,
  type WorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'

export type SurfaceMode = 'chat' | 'workspace' | 'board'
const key = 'murcott.surface.v1'
const changed = 'murcott:surface-changed'
const positions = new Map<SurfaceMode, WorkspaceSelection>()
let current: SurfaceMode | null = null
function read(): SurfaceMode {
  try {
    const mode = window.localStorage.getItem(key)
    return mode === 'chat' || mode === 'board' ? mode : 'workspace'
  } catch {
    return 'workspace'
  }
}
function snapshot(): SurfaceMode {
  if (!windowBridge()?.board) {
    return 'workspace'
  }
  return (current ??= read())
}
function subscribe(listener: () => void): () => void {
  function sync(): void {
    listener()
  }
  window.addEventListener(changed, sync)
  return () => window.removeEventListener(changed, sync)
}
export function useSurfaceMode(): SurfaceMode {
  return useSyncExternalStore(subscribe, snapshot, () => 'workspace')
}
export function selectSurface(mode: SurfaceMode, restore = true): void {
  const previous = snapshot()
  if (previous === mode) {
    return
  }
  const state = useAppStore.getState()
  if (previous !== 'board') {
    positions.set(previous, captureWorkspaceSelection(state))
  }
  const before = positions.get(mode)
  current = mode
  try {
    window.localStorage.setItem(key, mode)
  } catch {
    /* a temporary profile can be read-only */
  }
  if (state.activeView !== 'terminal') {
    state.setActiveView('terminal')
  }
  if (state.sidebarBody === 'agents') {
    state.setSidebarBody('workspaces')
  }
  if (restore && before) {
    restoreWorkspaceSelection(state, before)
  }
  window.dispatchEvent(new Event(changed))
}
