import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { useAppStore } from '@/store'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import { isThisComputerHost } from './files/os-open/this-computer-host'
import { isBotHomeTabOwnedLocally, isFromOwnerRouting } from './workspace/ownership/route-bot-open'

// A terminal can be active in the host's tab book while this window shows the member's Home.
const key = 'murcott.room.homes.v1'
const limit = 32
const shown = new Set<string>()
const returning = new Set<string>()

export function restoreRoomHomes(front: string | null): () => void {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (front && Array.isArray(value) && value[0] === front && value.length <= limit + 1) {
      for (const id of value.slice(1)) {
        if (typeof id === 'string' && id.length < 256) {
          shown.add(id)
          returning.add(id)
        }
      }
    }
  } catch {
    // With storage unavailable the normal workspace selection stands.
  }
  return () => {
    shown.clear()
    returning.clear()
  }
}

export function noteLocalHome(sessionId: string, home: boolean): void {
  returning.delete(sessionId)
  shown.delete(sessionId)
  if (home) {
    shown.add(sessionId)
  }
}

export function saveRoomHomes(room: string): void {
  try {
    const value = JSON.stringify([room, ...Array.from(shown).slice(-limit)])
    if (localStorage.getItem(key) !== value) {
      localStorage.setItem(key, value)
    }
  } catch {
    // The room itself can still reopen.
  }
}

export function takeRoomHome(bot: Bot): boolean {
  const session = bot.chatSessionId
  if (!session || !isThisComputerHost(bot.hostId) || !returning.delete(session)) {
    return false
  }
  const workspace = folderWorkspaceKey(bot.folderWorkspaceId)
  const state = useAppStore.getState()
  const tab = selectActiveTabForWorktree(state, workspace)
  return (
    state.activeWorktreeId !== workspace &&
    !isFromOwnerRouting() &&
    isBotHomeTabOwnedLocally(bot) &&
    (!tab || (tab.contentType === 'terminal' && isThisComputerHost(tab.executionHostId)))
  )
}
